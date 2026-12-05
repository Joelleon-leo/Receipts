import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AccountCreateTransaction,
  AccountId,
  Client,
  Hbar,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
  Transaction,
  TransactionId,
  type TransactionReceipt,
} from "@hashgraph/sdk";
import { fetchWithRetry, getDataDir, getHederaConfig } from "./config.js";
import { dbGetState, dbSetState } from "./db.js";
import type {
  CommitVerificationResult,
  Direction,
  HcsAgentDecisionPayload,
  HcsCommitPayload,
  HcsMessagePayload,
  HcsRevealPayload,
  HcsSubmitResult,
  MarketPair,
  MirrorTopicMessage,
  SellerId,
} from "./types.js";

interface HcsStateFile {
  topicId: string;
  createdAtIso: string;
  createTxId?: string;
}

const MIRROR_NODE_BASE = "https://testnet.mirrornode.hedera.com/api/v1";

/**
 * Parses a Hedera private key supporting raw hex ECDSA (with or without 0x)
 * as well as DER-encoded keys.
 */
export function parseHederaPrivateKey(rawKey: string): PrivateKey {
  const trimmed = rawKey.trim();
  const noPrefix = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;

  if (noPrefix.startsWith("302e") || noPrefix.startsWith("3030") || noPrefix.length > 64) {
    return PrivateKey.fromStringDer(noPrefix);
  }
  return PrivateKey.fromStringECDSA(noPrefix);
}

export function createHederaClient(): { client: Client; accountId: AccountId; privateKey: PrivateKey } {
  const cfg = getHederaConfig();
  const accountId = AccountId.fromString(cfg.accountId);
  const privateKey = parseHederaPrivateKey(cfg.privateKey);
  const client = Client.forTestnet();
  client.setOperator(accountId, privateKey);
  client.setMaxAttempts(25);
  client.setMaxNodeAttempts(2);
  client.setNodeMinBackoff(200);
  client.setNodeMaxBackoff(2000);
  return { client, accountId, privateKey };
}

/**
 * Shared Hedera transaction executor with fresh TransactionId generation on retries,
 * eliminating BUSY / DUPLICATE_TRANSACTION precheck collisions on Testnet.
 */
export async function executeHederaTxWithRetry<T extends Transaction>(
  buildTx: () => T,
  maxAttempts = 4
): Promise<{ transactionId: string; receipt: TransactionReceipt }> {
  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { client, accountId } = createHederaClient();
    try {
      if (attempt > 0) {
        await new Promise((resolve) => setTimeout(resolve, 450 * attempt));
      }
      const tx = buildTx();
      tx.setTransactionId(TransactionId.generate(accountId));
      const response = await tx.execute(client);
      const receipt = await response.getReceipt(client);
      return {
        transactionId: response.transactionId.toString(),
        receipt,
      };
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const retryable =
        msg.includes("DUPLICATE_TRANSACTION") ||
        msg.includes("BUSY") ||
        msg.includes("PLATFORM_TRANSACTION_NOT_CREATED");
      if (!retryable || attempt === maxAttempts - 1) {
        throw err;
      }
    } finally {
      client.close();
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function getHederaHbarBalance(): Promise<{ accountId: string; hbars: string }> {
  const cfg = getHederaConfig();
  const url = `${MIRROR_NODE_BASE}/accounts/${encodeURIComponent(cfg.accountId)}`;
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) {
    throw new Error(`Mirror Node balance lookup failed (${res.status}): ${await res.text()}`);
  }
  const data = (await res.json()) as { account?: string; balance?: { balance?: number } };
  const tinybars = data.balance?.balance ?? 0;
  const hbars = (tinybars / 100_000_000).toFixed(4);
  return {
    accountId: data.account ?? cfg.accountId,
    hbars: `${hbars} ℏ`,
  };
}

function getHcsStatePath(): string {
  return path.join(getDataDir(), "hcs-state.json");
}

function readSavedTopicId(): string | undefined {
  const dbState = dbGetState<Partial<HcsStateFile>>("hcs_state");
  if (dbState?.topicId?.trim()) return dbState.topicId.trim();
  const statePath = getHcsStatePath();
  if (!fs.existsSync(statePath)) return undefined;
  const raw = fs.readFileSync(statePath, "utf8");
  const parsed = JSON.parse(raw) as Partial<HcsStateFile>;
  return parsed.topicId?.trim() || undefined;
}

function saveTopicState(state: HcsStateFile): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(getHcsStatePath(), JSON.stringify(state, null, 2), "utf8");
  dbSetState("hcs_state", state);
}

interface SellerWalletFile {
  accountId: string;
  privateKeyHex: string;
  evmAddress: string;
  createdAtIso: string;
}

/**
 * Ensures x402 payments settle to a distinct Hedera Testnet seller account
 * (Hedera exact scheme rejects self-transfers where payer === payTo).
 */
export async function ensureSellerTreasuryAccount(): Promise<string> {
  const cfg = getHederaConfig();
  const envPayTo = process.env.X402_PAY_TO_ACCOUNT?.trim();
  if (envPayTo && envPayTo !== cfg.accountId) {
    return envPayTo;
  }

  const walletPath = path.join(getDataDir(), "seller-wallet.json");
  if (fs.existsSync(walletPath)) {
    const saved = JSON.parse(fs.readFileSync(walletPath, "utf8")) as Partial<SellerWalletFile>;
    if (saved.accountId && saved.accountId !== cfg.accountId) {
      return saved.accountId;
    }
  }

  const sellerKey = PrivateKey.generateECDSA();
  const { receipt } = await executeHederaTxWithRetry(
    () =>
      new AccountCreateTransaction({
        key: sellerKey.publicKey,
        initialBalance: new Hbar(2),
        accountMemo: "Receipts Signal Seller Treasury",
      })
  );
  if (!receipt.accountId) {
    throw new Error("AccountCreateTransaction did not return a seller accountId.");
  }
  const accountId = receipt.accountId.toString();
  fs.mkdirSync(getDataDir(), { recursive: true });
  const record: SellerWalletFile = {
    accountId,
    privateKeyHex: `0x${sellerKey.toStringRaw()}`,
    evmAddress: `0x${sellerKey.publicKey.toEvmAddress()}`,
    createdAtIso: new Date().toISOString(),
  };
  fs.writeFileSync(walletPath, JSON.stringify(record, null, 2), "utf8");
  return accountId;
}

export function buildHashScanTxUrl(transactionIdOrHash: string): string {
  return `https://hashscan.io/testnet/transaction/${encodeURIComponent(transactionIdOrHash)}`;
}

export function buildHashScanTopicUrl(topicId: string): string {
  return `https://hashscan.io/testnet/topic/${encodeURIComponent(topicId)}`;
}

export async function createHcsTopic(memo = "Receipts Verifiable Signal Audit Log"): Promise<{
  topicId: string;
  transactionId: string;
  hashScanTopicUrl: string;
  hashScanTxUrl: string;
}> {
  const { transactionId, receipt } = await executeHederaTxWithRetry(
    () => new TopicCreateTransaction().setTopicMemo(memo)
  );
  if (!receipt.topicId) {
    throw new Error("Hedera TopicCreateTransaction succeeded without returning a topicId.");
  }
  const topicId = receipt.topicId.toString();

  saveTopicState({
    topicId,
    createdAtIso: new Date().toISOString(),
    createTxId: transactionId,
  });

  return {
    topicId,
    transactionId,
    hashScanTopicUrl: buildHashScanTopicUrl(topicId),
    hashScanTxUrl: buildHashScanTxUrl(transactionId),
  };
}

export async function ensureHcsTopicId(): Promise<string> {
  const envTopicId = process.env.HEDERA_TOPIC_ID?.trim();
  if (envTopicId) return envTopicId;

  const saved = readSavedTopicId();
  if (saved) return saved;

  const created = await createHcsTopic();
  return created.topicId;
}

/**
 * Canonical sorted-key JSON preimage for v2 prediction commitments (domain-separated).
 */
export function buildCanonicalCommitmentPreimage(params: {
  sellerId: SellerId;
  ensName: string;
  pair: MarketPair;
  windowId: string;
  windowStartMs: number;
  windowEndMs: number;
  direction: Direction;
  targetMovePct: number;
  salt: string;
}): string {
  return JSON.stringify({
    direction: params.direction,
    ensName: params.ensName,
    pair: params.pair,
    salt: params.salt,
    sellerId: params.sellerId,
    targetMovePct: Number(params.targetMovePct.toFixed(4)),
    version: "2",
    windowEndMs: params.windowEndMs,
    windowId: params.windowId,
    windowStartMs: params.windowStartMs,
  });
}

/**
 * Computes canonical v2 SHA-256 commitment digest binding seller, market, window, and prediction.
 */
export function computeCanonicalCommitmentHash(params: {
  sellerId: SellerId;
  ensName: string;
  pair: MarketPair;
  windowId: string;
  windowStartMs: number;
  windowEndMs: number;
  direction: Direction;
  targetMovePct: number;
  salt: string;
}): string {
  const canonical = buildCanonicalCommitmentPreimage(params);
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Legacy v1 pipe-delimited SHA-256 digest (kept for verifying earlier Topic messages).
 */
export function computeCommitmentHash(params: {
  windowId: string;
  pair: MarketPair;
  direction: Direction;
  targetMovePct: number;
  salt: string;
}): string {
  const canonical = `${params.windowId}|${params.pair}|${params.direction}|${params.targetMovePct.toFixed(4)}|${params.salt}`;
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}

/**
 * Converts Hedera Mirror Node timestamp ("1733245678.123456789") into exact integer nanoseconds.
 */
export function parseConsensusTimestampNs(consensusTimestamp: string): bigint {
  const [secStr = "0", nanoStr = "0"] = consensusTimestamp.split(".");
  const seconds = BigInt(secStr || "0");
  const nanos = BigInt(nanoStr.padEnd(9, "0").slice(0, 9));
  return seconds * 1_000_000_000n + nanos;
}

/**
 * Converts Hedera Mirror Node timestamp ("1733245678.123456789") into epoch milliseconds.
 */
export function parseConsensusTimestampMs(consensusTimestamp: string): number {
  const ns = parseConsensusTimestampNs(consensusTimestamp);
  return Number(ns / 1_000_000n);
}

async function waitForMirrorSequence(
  topicId: string,
  sequenceNumber: number,
  maxAttempts = 12,
  delayMs = 1500
): Promise<MirrorTopicMessage | null> {
  const url = `${MIRROR_NODE_BASE}/topics/${encodeURIComponent(topicId)}/messages/${sequenceNumber}`;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    if (res.ok) {
      const row = (await res.json()) as RawMirrorTopicMessage;
      return parseMirrorMessageRow(row);
    }
    if (res.status !== 404) {
      throw new Error(`Mirror Node HTTP ${res.status} polling message #${sequenceNumber}: ${await res.text()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
  return null;
}

export async function submitHcsMessage(
  topicId: string,
  payload: HcsMessagePayload,
  options: { waitForMirror?: boolean } = {}
): Promise<HcsSubmitResult> {
  const serialized = JSON.stringify(payload);
  const { transactionId, receipt } = await executeHederaTxWithRetry(
    () => new TopicMessageSubmitTransaction({ topicId, message: serialized })
  );
  const sequenceNumber = Number(receipt.topicSequenceNumber?.toString() ?? "0");

  let consensusTimestamp: string | null = null;
  let consensusMs: number | null = null;

  if (options.waitForMirror !== false && sequenceNumber > 0) {
    const mirrorMsg = await waitForMirrorSequence(topicId, sequenceNumber);
    if (mirrorMsg) {
      consensusTimestamp = mirrorMsg.consensusTimestamp;
      consensusMs = mirrorMsg.consensusMs;
    }
  }

  return {
    topicId,
    sequenceNumber,
    transactionId,
    consensusTimestamp,
    consensusMs,
    hashScanTxUrl: buildHashScanTxUrl(transactionId),
    hashScanTopicUrl: buildHashScanTopicUrl(topicId),
  };
}

export async function postCommitToHcs(
  topicId: string,
  commit: Omit<HcsCommitPayload, "type" | "version">
): Promise<HcsSubmitResult> {
  return submitHcsMessage(topicId, {
    type: "COMMIT",
    version: 1,
    ...commit,
  });
}

export async function postRevealToHcs(
  topicId: string,
  reveal: Omit<HcsRevealPayload, "type" | "version">
): Promise<HcsSubmitResult> {
  return submitHcsMessage(topicId, {
    type: "REVEAL",
    version: 1,
    ...reveal,
  });
}

export async function postAgentDecisionToHcs(
  topicId: string,
  decision: Omit<HcsAgentDecisionPayload, "type" | "version">
): Promise<HcsSubmitResult> {
  return submitHcsMessage(topicId, {
    type: "AGENT_DECISION",
    version: 1,
    ...decision,
  });
}

interface RawMirrorTopicMessage {
  sequence_number: number;
  consensus_timestamp: string;
  payer_account_id: string;
  message: string;
}

interface RawMirrorMessageResponse {
  messages?: RawMirrorTopicMessage[];
  links?: { next?: string | null };
}

function parseMirrorMessageRow(row: RawMirrorTopicMessage): MirrorTopicMessage {
  const rawText = Buffer.from(row.message, "base64").toString("utf8");
  const consensusMs = parseConsensusTimestampMs(row.consensus_timestamp);
  let parsed: HcsMessagePayload | null = null;
  try {
    const candidate = JSON.parse(rawText) as Partial<HcsMessagePayload>;
    if (candidate && typeof candidate.type === "string") {
      parsed = candidate as HcsMessagePayload;
    }
  } catch {
    parsed = null;
  }

  return {
    sequenceNumber: row.sequence_number,
    consensusTimestamp: row.consensus_timestamp,
    consensusMs,
    consensusIso: new Date(consensusMs).toISOString(),
    payerAccountId: row.payer_account_id,
    rawText,
    parsed,
  };
}

export async function fetchMirrorTopicMessages(
  topicId: string,
  options: { limit?: number; order?: "asc" | "desc"; maxPages?: number } = {}
): Promise<MirrorTopicMessage[]> {
  const params = new URLSearchParams();
  params.set("limit", String(options.limit ?? 100));
  if (options.order) {
    params.set("order", options.order);
  }

  const maxPages = options.maxPages ?? 5;
  let nextUrl: string | null =
    `${MIRROR_NODE_BASE}/topics/${encodeURIComponent(topicId)}/messages?${params.toString()}`;
  const allMessages: MirrorTopicMessage[] = [];

  for (let page = 0; page < maxPages && nextUrl; page++) {
    const res = await fetchWithRetry(nextUrl, { headers: { accept: "application/json" } });
    if (!res.ok) {
      throw new Error(`Mirror Node HTTP ${res.status} fetching topic ${topicId}: ${await res.text()}`);
    }

    const data = (await res.json()) as RawMirrorMessageResponse;
    allMessages.push(...(data.messages ?? []).map(parseMirrorMessageRow));

    const rawNext = data.links?.next;
    nextUrl = rawNext
      ? rawNext.startsWith("http")
        ? rawNext
        : `https://testnet.mirrornode.hedera.com${rawNext}`
      : null;
  }

  return allMessages;
}

/**
 * Independently verifies a COMMIT + REVEAL pair fetched from Hedera Mirror Node
 * using exact integer nanosecond consensus timestamps and canonical v2 / legacy v1 SHA-256 digests.
 */
export function verifyCommitAndReveal(
  commitMsg: MirrorTopicMessage,
  revealMsg: MirrorTopicMessage | null
): CommitVerificationResult {
  if (!commitMsg.parsed || commitMsg.parsed.type !== "COMMIT") {
    throw new Error(`Message #${commitMsg.sequenceNumber} is not a COMMIT payload.`);
  }
  const commit = commitMsg.parsed;
  const commitNs = parseConsensusTimestampNs(commitMsg.consensusTimestamp);
  const windowStartNs = BigInt(Math.trunc(commit.windowStartMs)) * 1_000_000n;
  const committedBeforeWindowStart = commitNs < windowStartNs;

  if (!revealMsg || !revealMsg.parsed || revealMsg.parsed.type !== "REVEAL") {
    return {
      valid: false,
      reason: "MISSING_REVEAL (seller hid call — counted as AUTO-LOSS)",
      hashMatches: false,
      committedBeforeWindowStart,
      commitConsensusIso: commitMsg.consensusIso,
      commitSequenceNumber: commitMsg.sequenceNumber,
      computedHash: "",
      expectedHash: commit.commitmentHash,
    };
  }

  const reveal = revealMsg.parsed;
  const canonicalV2Hash = computeCanonicalCommitmentHash({
    sellerId: reveal.sellerId,
    ensName: reveal.ensName,
    pair: reveal.pair,
    windowId: reveal.windowId,
    windowStartMs: commit.windowStartMs,
    windowEndMs: commit.windowEndMs,
    direction: reveal.direction,
    targetMovePct: reveal.targetMovePct,
    salt: reveal.salt,
  });
  const legacyV1Hash = computeCommitmentHash({
    windowId: reveal.windowId,
    pair: reveal.pair,
    direction: reveal.direction,
    targetMovePct: reveal.targetMovePct,
    salt: reveal.salt,
  });

  const matchedV2 = canonicalV2Hash === commit.commitmentHash;
  const matchedV1 = legacyV1Hash === commit.commitmentHash;
  const hashMatches = matchedV2 || matchedV1;
  const computedHash = matchedV1 && !matchedV2 ? legacyV1Hash : canonicalV2Hash;

  if (!committedBeforeWindowStart) {
    return {
      valid: false,
      reason: `BACKDATED_COMMIT (HCS consensus ${commitMsg.consensusIso} >= windowStart ${new Date(commit.windowStartMs).toISOString()})`,
      hashMatches,
      committedBeforeWindowStart,
      commitConsensusIso: commitMsg.consensusIso,
      commitSequenceNumber: commitMsg.sequenceNumber,
      computedHash,
      expectedHash: commit.commitmentHash,
    };
  }

  if (!hashMatches) {
    return {
      valid: false,
      reason: "HASH_MISMATCH (revealed prediction does not match committed SHA-256 digest)",
      hashMatches,
      committedBeforeWindowStart,
      commitConsensusIso: commitMsg.consensusIso,
      commitSequenceNumber: commitMsg.sequenceNumber,
      computedHash,
      expectedHash: commit.commitmentHash,
    };
  }

  return {
    valid: true,
    reason: "VERIFIED (hash matches and committed before window opened)",
    hashMatches: true,
    committedBeforeWindowStart: true,
    commitConsensusIso: commitMsg.consensusIso,
    commitSequenceNumber: commitMsg.sequenceNumber,
    computedHash,
    expectedHash: commit.commitmentHash,
  };
}

export function getSellerIds(): SellerId[] {
  return ["momentum", "random", "fakealpha"];
}
