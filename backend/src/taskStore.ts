import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./config.js";
import { dbFetchTasks, dbGetCachedTasks, dbUpsertTask, initDatabase } from "./db.js";
import {
  buildHashScanTopicUrl,
  buildHashScanTxUrl,
  ensureHcsTopicId,
  fetchMirrorTopicMessages,
} from "./hcs.js";
import type { AgentTaskRecord, HcsAgentDecisionPayload } from "./types.js";

const MAX_TASKS_STORED = 60;

function getTasksPath(): string {
  return path.join(getDataDir(), "agent-tasks.json");
}

export function readStoredTasks(): AgentTaskRecord[] {
  const cached = dbGetCachedTasks();
  if (cached) return [...cached];
  const filePath = getTasksPath();
  if (!fs.existsSync(filePath)) return [];
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as AgentTaskRecord[];
  } catch {
    return [];
  }
}

export function upsertStoredTask(task: AgentTaskRecord): AgentTaskRecord {
  fs.mkdirSync(getDataDir(), { recursive: true });
  const existing = readStoredTasks();
  const idx = existing.findIndex((t) => t.taskId === task.taskId);
  if (idx >= 0) {
    existing[idx] = task;
  } else {
    existing.unshift(task);
  }
  const trimmed = existing
    .sort((a, b) => Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso))
    .slice(0, MAX_TASKS_STORED);
  fs.writeFileSync(getTasksPath(), JSON.stringify(trimmed, null, 2), "utf8");
  dbUpsertTask(task);
  return task;
}

/**
 * Returns local/PostgreSQL persistent task runs merged with immutable AGENT_DECISION entries
 * from Hedera Mirror Node so cold deployments still render verified onchain history.
 */
export async function getAllAgentTasks(): Promise<AgentTaskRecord[]> {
  await initDatabase();
  const dbRows = await dbFetchTasks();
  const stored = dbRows ?? readStoredTasks();
  try {
    const topicId = await ensureHcsTopicId();
    const topicUrl = buildHashScanTopicUrl(topicId);
    const messages = await fetchMirrorTopicMessages(topicId, { limit: 100, order: "desc" });
    const knownAuditUrls = new Set(stored.map((t) => t.decisionAuditTxUrl).filter(Boolean));
    const knownSwapUrls = new Set(
      stored.flatMap((t) => [t.saucerSwapTxUrl, t.uniswapTxUrl].filter(Boolean))
    );

    const hydrated: AgentTaskRecord[] = [];
    for (const m of messages) {
      if (m.parsed?.type !== "AGENT_DECISION") continue;
      const d = m.parsed as HcsAgentDecisionPayload;
      const swapUrl =
        d.swapTxUrl ||
        (d.swapTxHash
          ? d.swapTxHash.startsWith("0x")
            ? `https://sepolia.basescan.org/tx/${d.swapTxHash}`
            : buildHashScanTxUrl(d.swapTxHash)
          : null);
      if (swapUrl && knownSwapUrls.has(swapUrl)) continue;
      if (knownAuditUrls.has(topicUrl) && d.timestampMs && stored.some((s) => Math.abs(Date.parse(s.createdAtIso) - d.timestampMs) < 15_000)) {
        continue;
      }

      hydrated.push({
        taskId: `HCS-${m.sequenceNumber}-${d.timestampMs}`,
        operation: "BUYER_TRADE",
        prompt: `Onchain HCS #${m.sequenceNumber} decision (${d.routedVenue})`,
        createdAtIso: m.consensusIso,
        updatedAtIso: m.consensusIso,
        status: d.selectedSeller ? "EXECUTED" : "ABORTED_NO_TRUSTED_SELLER",
        summary: d.summary,
        groqReasoning: d.summary,
        selectedSeller: d.selectedSeller,
        rejectedSellers: d.rejectedSellers,
        x402TxUrl: d.x402TxHash ? buildHashScanTxUrl(d.x402TxHash) : null,
        saucerSwapTxUrl:
          d.routedVenue === "SAUCERSWAP_HEDERA" ? swapUrl : null,
        uniswapTxUrl:
          d.routedVenue === "UNISWAP_BASE_SEPOLIA" ? swapUrl : null,
        decisionAuditTxUrl: topicUrl,
        steps: [
          {
            step: "HCS_MIRROR_RECORD",
            detail: `Verified HCS Seq #${m.sequenceNumber} on topic ${topicId}`,
            timestampIso: m.consensusIso,
            txUrl: topicUrl,
          },
          ...(d.x402TxHash
            ? [
                {
                  step: "X402_SETTLEMENT",
                  detail: `Blocky402 settlement ${d.x402TxHash}`,
                  timestampIso: m.consensusIso,
                  txUrl: buildHashScanTxUrl(d.x402TxHash),
                },
              ]
            : []),
          ...(swapUrl
            ? [
                {
                  step: "DEX_SWAP",
                  detail: `Executed on ${d.routedVenue}`,
                  timestampIso: m.consensusIso,
                  txUrl: swapUrl,
                },
              ]
            : []),
        ],
      });
    }

    return [...stored, ...hydrated].sort(
      (a, b) => Date.parse(b.createdAtIso) - Date.parse(a.createdAtIso)
    );
  } catch {
    return stored;
  }
}
