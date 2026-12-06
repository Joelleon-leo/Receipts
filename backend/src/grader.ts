import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./config.js";
import { dbGetCachedSnapshots, dbUpsertSnapshot } from "./db.js";
import {
  buildHashScanTopicUrl,
  computeCommitmentHash,
  fetchMirrorTopicMessages,
  getSellerIds,
  verifyCommitAndReveal,
} from "./hcs.js";
import { getSaucerSwapQuote, HBAR_SAUCE_BENCHMARK, readHbarSauceBenchmark } from "./saucerswap.js";
import { getSellerConfigs } from "./sellers.js";
import type {
  Direction,
  GradedWindowRecord,
  HcsCommitPayload,
  HcsRevealPayload,
  MarketPair,
  MirrorTopicMessage,
  SellerId,
  SellerScoreSummary,
  WindowPriceSnapshot,
  WindowVerdict,
} from "./types.js";
import { fetchUniswapEthUsdcPrice } from "./uniswap.js";

function getSnapshotsPath(): string {
  return path.join(getDataDir(), "window-snapshots.json");
}

export function readWindowSnapshots(): WindowPriceSnapshot[] {
  const cached = dbGetCachedSnapshots();
  if (cached) return [...cached];
  const filePath = getSnapshotsPath();
  if (!fs.existsSync(filePath)) return [];
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as WindowPriceSnapshot[];
}

export function saveWindowSnapshot(snapshot: WindowPriceSnapshot): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
  const existing = readWindowSnapshots();
  const idx = existing.findIndex((s) => s.windowId === snapshot.windowId);
  if (idx >= 0) {
    existing[idx] = snapshot;
  } else {
    existing.push(snapshot);
  }
  fs.writeFileSync(getSnapshotsPath(), JSON.stringify(existing, null, 2), "utf8");
  dbUpsertSnapshot(snapshot);
}

/**
 * Snapshots real neutral starting market price via Uniswap Trading API (for ETH/USDC)
 * or live market spot (for HBAR/SAUCE).
 */
export function scheduleLiveForecastWindow(nowMs = Date.now(), pair: MarketPair = "ETH/USDC") {
  // Both HCS commits need time to reach consensus before sampling the opening quote.
  const windowStartMs = nowMs + 90_000;
  return { windowStartMs, windowEndMs: windowStartMs + (pair === "HBAR/SAUCE" ? 180_000 : 60_000) };
}

export async function captureStartPriceSnapshot(params: {
  windowId: string;
  pair: MarketPair;
  windowStartMs: number;
  windowEndMs: number;
}): Promise<WindowPriceSnapshot> {
  if (params.pair === "ETH/USDC") {
    const uni = await fetchUniswapEthUsdcPrice();
    const snap: WindowPriceSnapshot = {
      windowId: params.windowId,
      pair: params.pair,
      windowStartMs: params.windowStartMs,
      windowEndMs: params.windowEndMs,
      startCapturedAtIso: new Date().toISOString(),
      startPriceUsd: uni.ethPriceUsd,
      priceSource: `Uniswap Trading API (${uni.source})`,
    };
    saveWindowSnapshot(snap);
    return snap;
  }

  const saucePerHbar = await readHbarSauceBenchmark();
  const snap: WindowPriceSnapshot = {
    windowId: params.windowId,
    pair: params.pair,
    windowStartMs: params.windowStartMs,
    windowEndMs: params.windowEndMs,
    startCapturedAtIso: new Date().toISOString(),
    startPriceUsd: saucePerHbar,
    priceSource: HBAR_SAUCE_BENCHMARK,
  };
  saveWindowSnapshot(snap);
  return snap;
}

export async function captureEndPriceSnapshot(
  windowId: string
): Promise<WindowPriceSnapshot> {
  const all = readWindowSnapshots();
  const snap = all.find((s) => s.windowId === windowId);
  if (!snap) {
    throw new Error(`No start price snapshot found for window ${windowId}`);
  }

  if (snap.pair === "ETH/USDC") {
    const uni = await fetchUniswapEthUsdcPrice();
    const updated: WindowPriceSnapshot = { ...snap, endCapturedAtIso: new Date().toISOString(), endPriceUsd: uni.ethPriceUsd };
    saveWindowSnapshot(updated);
    return updated;
  }

  if (snap.priceSource.includes("SaucerSwap")) {
    const saucePerHbar = snap.priceSource === HBAR_SAUCE_BENCHMARK
      ? await readHbarSauceBenchmark()
      : Number((await getSaucerSwapQuote(1)).expectedSauceFormatted);
    if (Number.isFinite(saucePerHbar) && saucePerHbar > 0) {
      const updated: WindowPriceSnapshot = { ...snap, endCapturedAtIso: new Date().toISOString(), endPriceUsd: saucePerHbar };
      saveWindowSnapshot(updated);
      return updated;
    }
  }

  throw new Error("Missing matching SAUCE per HBAR closing benchmark.");
}

function classifyDirectionMove(
  startPrice: number,
  endPrice: number
): { actualDirection: Direction | "FLAT"; movePct: number } {
  const movePct = Number((((endPrice - startPrice) / startPrice) * 100).toFixed(4));
  if (endPrice > startPrice) return { actualDirection: "UP", movePct };
  if (endPrice < startPrice) return { actualDirection: "DOWN", movePct };
  return { actualDirection: "FLAT", movePct: 0 };
}

/**
 * Reads ALL commit/reveal messages straight from Hedera Mirror Node,
 * pairs them with Uniswap/market price snapshots, catches missing reveals
 * and backdated/tampered commits, and computes verified win rates.
 */
export async function gradeAllFromMirrorNode(
  topicId: string,
  options: { nowMs?: number; messages?: MirrorTopicMessage[]; snapshots?: WindowPriceSnapshot[] } = {}
): Promise<SellerScoreSummary[]> {
  const nowMs = options.nowMs ?? Date.now();
  const sellerConfigs = getSellerConfigs();
  const snapshots = options.snapshots ?? readWindowSnapshots();
  const messages =
    options.messages ?? (await fetchMirrorTopicMessages(topicId, { limit: 100, order: "asc", maxPages: Infinity }));

  // Index commits and reveals by `${sellerId}::${windowId}`
  const commits = new Map<string, MirrorTopicMessage>();
  const reveals = new Map<string, MirrorTopicMessage>();

  for (const msg of messages) {
    if (!msg.parsed) continue;
    if (msg.parsed.type === "COMMIT") {
      const c = msg.parsed as HcsCommitPayload;
      const key = `${c.sellerId}::${c.windowId}`;
      if (!commits.has(key)) commits.set(key, msg);
    } else if (msg.parsed.type === "REVEAL") {
      const r = msg.parsed as HcsRevealPayload;
      const key = `${r.sellerId}::${r.windowId}`;
      if (!reveals.has(key)) reveals.set(key, msg);
    }
  }

  const historyBySeller: Record<SellerId, GradedWindowRecord[]> = {
    momentum: [],
    random: [],
    fakealpha: [],
  };

  for (const [key, commitMsg] of commits.entries()) {
    const commit = commitMsg.parsed as HcsCommitPayload;
    const revealMsg = reveals.get(key) ?? null;
    const reveal = revealMsg?.parsed?.type === "REVEAL" ? (revealMsg.parsed as HcsRevealPayload) : null;
    const snap = snapshots.find((s) => s.windowId === commit.windowId);
    const proof = verifyCommitAndReveal(commitMsg, revealMsg);

    // Paid on-demand x402 execution signals (without benchmark price snapshots) are
    // signal deliveries rather than accuracy-graded market rounds.
    const isAdHocX402Delivery =
      !snap &&
      !revealMsg &&
      (commit.windowId.startsWith("X402-SIG-") ||
        commit.windowId.startsWith("HBAR-SAUCE-") ||
        commit.windowId.startsWith("ETH-USDC-"));
    if (isAdHocX402Delivery) {
      continue;
    }

    const graceMs = 4_000;
    const windowClosed = nowMs >= commit.windowEndMs + graceMs;

    let verdict: WindowVerdict = "PENDING";
    let reason = "Window still active";
    let actualDirection: Direction | "FLAT" | null = null;
    let actualMovePct: number | null = null;

    const validBenchmark = snap?.pair === commit.pair && snap.startCapturedAtIso && snap.endCapturedAtIso &&
      Date.parse(snap.startCapturedAtIso) >= commit.windowStartMs &&
      Date.parse(snap.startCapturedAtIso) < commit.windowEndMs &&
      Date.parse(snap.endCapturedAtIso) >= commit.windowEndMs &&
      (snap.pair === "ETH/USDC" ? snap.priceSource.includes("ETHEREUM_MAINNET") : snap.priceSource.includes("SAUCE per HBAR"));
    if (validBenchmark && snap?.endPriceUsd !== undefined) {
      const moved = classifyDirectionMove(snap.startPriceUsd, snap.endPriceUsd);
      actualDirection = moved.actualDirection;
      actualMovePct = moved.movePct;
    }

    if (!proof.committedBeforeWindowStart) {
      verdict = "CHEATER_BACKDATED";
      reason = proof.reason;
    } else if (revealMsg && !proof.hashMatches) {
      verdict = "CHEATER_TAMPERED";
      reason = proof.reason;
    } else if (!revealMsg && windowClosed) {
      verdict = "AUTO_LOSS_NO_REVEAL";
      reason = proof.reason;
    } else if (reveal && windowClosed && !validBenchmark) {
      verdict = "UNGRADABLE";
      reason = "Missing matching benchmark observations at the declared window boundaries";
    } else if (reveal && proof.valid && snap?.endPriceUsd !== undefined) {
      if (actualDirection === "FLAT") {
        verdict = "NEUTRAL";
        reason = "Flat market close (0.0000% move — excluded from wins/losses)";
      } else if (actualDirection === reveal.direction) {
        verdict = "WIN";
        reason = `Matched ${snap.priceSource} move (${actualMovePct! >= 0 ? "+" : ""}${actualMovePct}%)`;
      } else {
        verdict = "LOSS";
        reason = `Predicted ${reveal.direction} vs actual ${actualDirection} (${actualMovePct! >= 0 ? "+" : ""}${actualMovePct}%)`;
      }
    }

    const legacyHash = reveal
      ? computeCommitmentHash({
          windowId: reveal.windowId,
          pair: reveal.pair,
          direction: reveal.direction,
          targetMovePct: reveal.targetMovePct,
          salt: reveal.salt,
        })
      : "";
    const commitmentFormat: "v1-pipe" | "v2-canonical-json" =
      reveal && legacyHash === commit.commitmentHash ? "v1-pipe" : "v2-canonical-json";

    historyBySeller[commit.sellerId].push({
      windowId: commit.windowId,
      sellerId: commit.sellerId,
      ensName: sellerConfigs[commit.sellerId].ensName,
      pair: commit.pair,
      windowStartIso: new Date(commit.windowStartMs).toISOString(),
      windowEndIso: new Date(commit.windowEndMs).toISOString(),
      windowStartMs: commit.windowStartMs,
      windowEndMs: commit.windowEndMs,
      startPriceUsd: snap?.startPriceUsd ?? null,
      endPriceUsd: snap?.endPriceUsd ?? null,
      actualMovePct,
      actualDirection,
      predictedDirection: reveal?.direction ?? null,
      targetMovePct: reveal?.targetMovePct ?? null,
      salt: reveal?.salt ?? null,
      commitmentHash: commit.commitmentHash,
      commitmentFormat,
      commitConsensusTimestamp: commitMsg.consensusTimestamp,
      priceSource: snap?.priceSource ?? null,
      verdict,
      reason,
      commitSequenceNumber: commitMsg.sequenceNumber,
      commitConsensusIso: commitMsg.consensusIso,
      revealSequenceNumber: revealMsg?.sequenceNumber ?? null,
      hashScanTopicUrl: buildHashScanTopicUrl(topicId),
    });
  }

  return getSellerIds().map((sellerId) => {
    const cfg = sellerConfigs[sellerId];
    const records = historyBySeller[sellerId];
    const graded = records.filter((r) => r.verdict !== "PENDING" && r.verdict !== "NEUTRAL" && r.verdict !== "UNGRADABLE");

    const wins = graded.filter((r) => r.verdict === "WIN").length;
    const losses = graded.filter((r) => r.verdict === "LOSS").length;
    const hiddenLosses = graded.filter((r) => r.verdict === "AUTO_LOSS_NO_REVEAL").length;
    const cheatCount = graded.filter(
      (r) => r.verdict === "CHEATER_BACKDATED" || r.verdict === "CHEATER_TAMPERED"
    ).length;

    const totalGraded = graded.length;
    const verifiedWinRate = totalGraded > 0 ? Math.round((wins / totalGraded) * 100) : 0;
    // Apply accuracy policy per market at purchase time. Pruning records integrity failures.
    const status = cheatCount > 0 ? "PRUNED" : "ACTIVE";

    return {
      sellerId,
      ensName: cfg.ensName,
      displayName: cfg.displayName,
      claimedWinRate: cfg.claimedWinRate,
      verifiedWinRate,
      totalGraded,
      wins,
      losses,
      hiddenLosses,
      cheatCount,
      status,
      hcsTopicId: topicId,
      hashScanTopicUrl: buildHashScanTopicUrl(topicId),
      history: records,
    };
  });
}
