import dns from "node:dns";
import fs from "node:fs";
import path from "node:path";
import { Pool, type PoolConfig } from "pg";
import { getDataDir } from "./config.js";
import type { AgentTaskRecord, WindowPriceSnapshot } from "./types.js";

let pool: Pool | null = null;
let initPromise: Promise<boolean> | null = null;
let dbConnected = false;

// In-memory write-through caches hydrated from PostgreSQL on startup
let tasksCache: AgentTaskRecord[] | null = null;
let secretsCache: unknown[] | null = null;
let snapshotsCache: WindowPriceSnapshot[] | null = null;
const stateCache = new Map<string, unknown>();

function getConnectionString(): string | undefined {
  return process.env.DATABASE_URL?.trim() || undefined;
}

export function isDatabaseEnabled(): boolean {
  return Boolean(getConnectionString());
}

export function isDatabaseConnected(): boolean {
  return dbConnected;
}

async function resolveHostFallback(hostname: string): Promise<string> {
  try {
    const res = await dns.promises.lookup(hostname, { family: 4 });
    if (res.address) return res.address;
  } catch {
    // OS/ISP DNS refused or failed; fall back to public IPv4 DNS for Neon SNI
  }
  const resolver = new dns.promises.Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers(["8.8.8.8", "1.1.1.1"]);
  const addrs = await resolver.resolve4(hostname);
  if (addrs[0]) return addrs[0];
  return hostname;
}

async function createPoolWithFallback(): Promise<Pool | null> {
  const conn = getConnectionString();
  if (!conn) return null;
  if (pool) return pool;

  const parsed = new URL(conn);
  const resolvedIp = await resolveHostFallback(parsed.hostname);
  const useSsl = conn.includes("sslmode=require") || conn.includes("neon.tech");

  const cfg: PoolConfig = {
    host: resolvedIp,
    port: parsed.port ? Number(parsed.port) : 5432,
    database: parsed.pathname.replace(/^\//, ""),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    ...(useSsl
      ? {
          ssl: {
            rejectUnauthorized: false,
            servername: parsed.hostname,
          },
        }
      : {}),
  };
  pool = new Pool(cfg);
  pool.on("error", (error) => {
    console.warn("[db] Idle PostgreSQL connection failed:", error.message);
  });
  return pool;
}

function getPool(): Pool | null {
  return pool;
}

function readLocalJsonIfExists<T>(filename: string): T | null {
  const fullPath = path.join(getDataDir(), filename);
  if (!fs.existsSync(fullPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(fullPath, "utf8")) as T;
  } catch {
    return null;
  }
}

/**
 * Initializes PostgreSQL schema, hydrates in-memory caches, and backfills
 * existing local JSON records on first connection so no history is lost.
 */
export async function initDatabase(): Promise<boolean> {
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const p = await createPoolWithFallback();
      if (!p) return false;

      await p.query(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          evm_address TEXT UNIQUE,
          hedera_account_id TEXT,
          policy_json JSONB,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        CREATE TABLE IF NOT EXISTS agent_tasks (
          task_id TEXT PRIMARY KEY,
          decision_id TEXT,
          operation TEXT NOT NULL,
          status TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL,
          payload JSONB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS seller_secrets (
          seller_id TEXT NOT NULL,
          window_id TEXT NOT NULL,
          pair TEXT NOT NULL,
          window_start_ms BIGINT NOT NULL,
          payload JSONB NOT NULL,
          PRIMARY KEY (seller_id, window_id)
        );

        CREATE TABLE IF NOT EXISTS window_snapshots (
          window_id TEXT PRIMARY KEY,
          pair TEXT NOT NULL,
          window_start_ms BIGINT NOT NULL,
          payload JSONB NOT NULL
        );

        CREATE TABLE IF NOT EXISTS protocol_state (
          key TEXT PRIMARY KEY,
          value_json JSONB NOT NULL,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );
      `);

      // Hydrate tasks (and backfill from agent-tasks.json if table is empty)
      const taskRows = await p.query<{ payload: AgentTaskRecord }>(
        "SELECT payload FROM agent_tasks ORDER BY created_at DESC LIMIT 100"
      );
      if (taskRows.rows.length === 0) {
        const localTasks = readLocalJsonIfExists<AgentTaskRecord[]>("agent-tasks.json") ?? [];
        for (const t of localTasks) {
          await p.query(
            `INSERT INTO agent_tasks (task_id, decision_id, operation, status, created_at, updated_at, payload)
             VALUES ($1, $2, $3, $4, $5, $6, $7)
             ON CONFLICT (task_id) DO NOTHING`,
            [
              t.taskId,
              t.decisionId ?? null,
              t.operation,
              t.status,
              t.createdAtIso,
              t.updatedAtIso,
              JSON.stringify(t),
            ]
          );
        }
        tasksCache = localTasks;
      } else {
        tasksCache = taskRows.rows.map((r) => r.payload);
      }

      // Hydrate seller_secrets (and backfill from seller-secrets.json if empty)
      const secretRows = await p.query<{ payload: Record<string, unknown> }>(
        "SELECT payload FROM seller_secrets ORDER BY window_start_ms ASC"
      );
      if (secretRows.rows.length === 0) {
        const localSecrets =
          readLocalJsonIfExists<Array<Record<string, unknown>>>("seller-secrets.json") ?? [];
        for (const s of localSecrets) {
          if (typeof s.sellerId === "string" && typeof s.windowId === "string") {
            await p.query(
              `INSERT INTO seller_secrets (seller_id, window_id, pair, window_start_ms, payload)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (seller_id, window_id) DO NOTHING`,
              [
                s.sellerId,
                s.windowId,
                String(s.pair ?? "ETH/USDC"),
                Number(s.windowStartMs ?? 0),
                JSON.stringify(s),
              ]
            );
          }
        }
        secretsCache = localSecrets;
      } else {
        secretsCache = secretRows.rows.map((r) => r.payload);
      }

      // Hydrate window_snapshots (and backfill from window-snapshots.json if empty)
      const snapRows = await p.query<{ payload: WindowPriceSnapshot }>(
        "SELECT payload FROM window_snapshots ORDER BY window_start_ms ASC"
      );
      if (snapRows.rows.length === 0) {
        const localSnaps =
          readLocalJsonIfExists<WindowPriceSnapshot[]>("window-snapshots.json") ?? [];
        for (const w of localSnaps) {
          await p.query(
            `INSERT INTO window_snapshots (window_id, pair, window_start_ms, payload)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (window_id) DO NOTHING`,
            [w.windowId, w.pair, w.windowStartMs, JSON.stringify(w)]
          );
        }
        snapshotsCache = localSnaps;
      } else {
        snapshotsCache = snapRows.rows.map((r) => r.payload);
      }

      // Hydrate protocol_state
      const stateRows = await p.query<{ key: string; value_json: unknown }>(
        "SELECT key, value_json FROM protocol_state"
      );
      for (const row of stateRows.rows) {
        stateCache.set(row.key, row.value_json);
      }

      const localHcs = readLocalJsonIfExists<Record<string, unknown>>("hcs-state.json");
      if (localHcs && !stateCache.has("hcs_state")) {
        stateCache.set("hcs_state", localHcs);
        await p.query(
          `INSERT INTO protocol_state (key, value_json) VALUES ('hcs_state', $1)
           ON CONFLICT (key) DO NOTHING`,
          [JSON.stringify(localHcs)]
        );
      }

      dbConnected = true;
      console.log(
        `🗄️  PostgreSQL connected (tasks=${tasksCache.length}, secrets=${secretsCache.length}, snapshots=${snapshotsCache.length})`
      );
      return true;
    } catch (err) {
      dbConnected = false;
      console.warn(
        "[db] PostgreSQL initialization failed (falling back to local JSON):",
        err instanceof Error ? err.message : err
      );
      return false;
    }
  })();

  return initPromise;
}

export function dbGetCachedTasks(): AgentTaskRecord[] | null {
  return tasksCache;
}

export function dbUpsertTask(task: AgentTaskRecord): void {
  if (tasksCache) {
    const idx = tasksCache.findIndex((t) => t.taskId === task.taskId);
    if (idx >= 0) {
      tasksCache[idx] = task;
    } else {
      tasksCache.unshift(task);
    }
    tasksCache.sort((a, b) => Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso));
  }

  const p = getPool();
  if (!p || !dbConnected) return;
  void p
    .query(
      `INSERT INTO agent_tasks (task_id, decision_id, operation, status, created_at, updated_at, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (task_id) DO UPDATE SET
         decision_id = COALESCE(EXCLUDED.decision_id, agent_tasks.decision_id),
         status = EXCLUDED.status,
         updated_at = EXCLUDED.updated_at,
         payload = EXCLUDED.payload`,
      [
        task.taskId,
        task.decisionId ?? null,
        task.operation,
        task.status,
        task.createdAtIso,
        task.updatedAtIso,
        JSON.stringify(task),
      ]
    )
    .catch((err) => console.warn("[db] task upsert error:", err instanceof Error ? err.message : err));
}

export async function dbFetchTasks(): Promise<AgentTaskRecord[] | null> {
  if (!dbConnected) return null;
  const p = getPool();
  if (!p) return null;
  try {
    const res = await p.query<{ payload: AgentTaskRecord }>(
      "SELECT payload FROM agent_tasks ORDER BY created_at DESC LIMIT 60"
    );
    tasksCache = res.rows.map((r) => r.payload);
    return tasksCache;
  } catch {
    return tasksCache;
  }
}

export function dbGetCachedSecrets<T>(): T[] | null {
  return secretsCache as T[] | null;
}

export function dbUpsertSecret<
  T extends { sellerId: string; windowId: string; pair: string; windowStartMs: number },
>(secret: T): void {
  if (secretsCache) {
    const typed = secretsCache as T[];
    const idx = typed.findIndex(
      (s) => s.sellerId === secret.sellerId && s.windowId === secret.windowId
    );
    if (idx >= 0) {
      typed[idx] = secret;
    } else {
      typed.push(secret);
    }
  }

  const p = getPool();
  if (!p || !dbConnected) return;
  void p
    .query(
      `INSERT INTO seller_secrets (seller_id, window_id, pair, window_start_ms, payload)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (seller_id, window_id) DO UPDATE SET payload = EXCLUDED.payload`,
      [
        secret.sellerId,
        secret.windowId,
        secret.pair,
        secret.windowStartMs,
        JSON.stringify(secret),
      ]
    )
    .catch((err) => console.warn("[db] secret upsert error:", err instanceof Error ? err.message : err));
}

export function dbGetCachedSnapshots(): WindowPriceSnapshot[] | null {
  return snapshotsCache;
}

export function dbUpsertSnapshot(snap: WindowPriceSnapshot): void {
  if (snapshotsCache) {
    const idx = snapshotsCache.findIndex((s) => s.windowId === snap.windowId);
    if (idx >= 0) {
      snapshotsCache[idx] = snap;
    } else {
      snapshotsCache.push(snap);
    }
  }

  const p = getPool();
  if (!p || !dbConnected) return;
  void p
    .query(
      `INSERT INTO window_snapshots (window_id, pair, window_start_ms, payload)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (window_id) DO UPDATE SET payload = EXCLUDED.payload`,
      [snap.windowId, snap.pair, snap.windowStartMs, JSON.stringify(snap)]
    )
    .catch((err) => console.warn("[db] snapshot upsert error:", err instanceof Error ? err.message : err));
}

export function dbGetState<T>(key: string): T | null {
  return (stateCache.get(key) as T | undefined) ?? null;
}

export function dbSetState(key: string, value: unknown): void {
  stateCache.set(key, value);
  const p = getPool();
  if (!p || !dbConnected) return;
  void p
    .query(
      `INSERT INTO protocol_state (key, value_json, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_at = NOW()`,
      [key, JSON.stringify(value)]
    )
    .catch((err) => console.warn("[db] state upsert error:", err instanceof Error ? err.message : err));
}

export async function dbHealthCheck(): Promise<{
  enabled: boolean;
  connected: boolean;
  counts?: { tasks: number; secrets: number; snapshots: number; users: number };
}> {
  if (!isDatabaseEnabled()) {
    return { enabled: false, connected: false };
  }
  const ok = await initDatabase();
  const p = getPool();
  if (!ok || !p) {
    return { enabled: true, connected: false };
  }
  const res = await p.query<{
    tasks: string;
    secrets: string;
    snapshots: string;
    users: string;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM agent_tasks) AS tasks,
      (SELECT COUNT(*) FROM seller_secrets) AS secrets,
      (SELECT COUNT(*) FROM window_snapshots) AS snapshots,
      (SELECT COUNT(*) FROM users) AS users
  `);
  const row = res.rows[0];
  return {
    enabled: true,
    connected: true,
    counts: {
      tasks: Number(row?.tasks ?? 0),
      secrets: Number(row?.secrets ?? 0),
      snapshots: Number(row?.snapshots ?? 0),
      users: Number(row?.users ?? 0),
    },
  };
}
