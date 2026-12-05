import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fetchWithRetry, getDataDir, getEnsParentDomain } from "./config.js";
import { dbGetCachedSecrets, dbUpsertSecret } from "./db.js";
import {
  computeCanonicalCommitmentHash,
  postCommitToHcs,
  postRevealToHcs,
} from "./hcs.js";
import { getSaucerSwapQuote } from "./saucerswap.js";
import { fetchUniswapEthUsdcPrice } from "./uniswap.js";
import type {
  Direction,
  HcsSubmitResult,
  MarketPair,
  SellerId,
  SignalPrediction,
} from "./types.js";

export interface SellerBotConfig {
  sellerId: SellerId;
  ensName: string;
  displayName: string;
  strategySummary: string;
  claimedWinRate: number;
  priceHbar: number;
}

export interface StoredSignalSecret {
  windowId: string;
  sellerId: SellerId;
  ensName: string;
  pair: MarketPair;
  direction: Direction;
  targetMovePct: number;
  salt: string;
  rationale: string;
  commitmentHash: string;
  windowStartMs: number;
  windowEndMs: number;
  commitTx: HcsSubmitResult;
  revealTx?: HcsSubmitResult;
  cheatedMode?: "MISSING_REVEAL" | "BACKDATED_COMMIT" | "TAMPERED_REVEAL";
}

export function getSellerConfigs(): Record<SellerId, SellerBotConfig> {
  const parent = getEnsParentDomain();
  return {
    momentum: {
      sellerId: "momentum",
      ensName: `momentum.${parent}`,
      displayName: "Momentum Quant",
      strategySummary: "Short-term price slope & moving-average momentum; always commits before window & reveals honestly.",
      claimedWinRate: 78,
      priceHbar: 0.05,
    },
    random: {
      sellerId: "random",
      ensName: `random.${parent}`,
      displayName: "Random Baseline",
      strategySummary: "Unbiased 50/50 coin-flip control bot; commits and reveals honestly.",
      claimedWinRate: 50,
      priceHbar: 0.05,
    },
    fakealpha: {
      sellerId: "fakealpha",
      ensName: `fakealpha.${parent}`,
      displayName: "FakeAlpha Signals",
      strategySummary: "Advertises 92% win rate; attempts to hide losing reveals and backdate late commits.",
      claimedWinRate: 92,
      priceHbar: 0.05,
    },
  };
}

function getSecretsPath(): string {
  return path.join(getDataDir(), "seller-secrets.json");
}

export function readStoredSecrets(): StoredSignalSecret[] {
  const cached = dbGetCachedSecrets<StoredSignalSecret>();
  if (cached) return [...cached];
  const filePath = getSecretsPath();
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8");
  return JSON.parse(raw) as StoredSignalSecret[];
}

function writeStoredSecrets(items: StoredSignalSecret[]): void {
  fs.mkdirSync(getDataDir(), { recursive: true });
  fs.writeFileSync(getSecretsPath(), JSON.stringify(items, null, 2), "utf8");
}

function upsertStoredSecret(record: StoredSignalSecret): void {
  const all = readStoredSecrets();
  const idx = all.findIndex(
    (x) => x.windowId === record.windowId && x.sellerId === record.sellerId
  );
  if (idx >= 0) {
    all[idx] = record;
  } else {
    all.push(record);
  }
  writeStoredSecrets(all);
  dbUpsertSecret(record);
}

export interface MarketContext {
  coinbaseDeltaUsd?: number;
  uniswapDeltaUsd?: number;
}

export interface LiveMarketFeed {
  recentPrices: number[];
  marketContext: MarketContext;
  coinbaseSpot?: number;
  uniswapPrice?: number;
}

/**
 * Fetches same-source live market ticks matching the prediction horizon:
 *   - ETH/USDC: 3 spaced Uniswap /quote samples (~10s Ethereum block order-flow)
 *   - HBAR/SAUCE: Coinbase HBAR-USD spot + 1m trend
 */
export async function fetchLiveMarketFeed(
  pair: MarketPair,
  options: { quick?: boolean } = {}
): Promise<LiveMarketFeed> {
  if (pair === "ETH/USDC") {
    if (options.quick) {
      const q1 = await fetchUniswapEthUsdcPrice();
      await new Promise((r) => setTimeout(r, 1200));
      const q2 = await fetchUniswapEthUsdcPrice();
      return {
        recentPrices: [q1.ethPriceUsd, q2.ethPriceUsd],
        marketContext: {},
        uniswapPrice: q2.ethPriceUsd,
      };
    }
    const q1 = await fetchUniswapEthUsdcPrice();
    await new Promise((r) => setTimeout(r, 5_000));
    const q2 = await fetchUniswapEthUsdcPrice();
    await new Promise((r) => setTimeout(r, 5_000));
    let q3 = await fetchUniswapEthUsdcPrice();
    if (q3.ethPriceUsd === q1.ethPriceUsd) {
      await new Promise((r) => setTimeout(r, 4_000));
      q3 = await fetchUniswapEthUsdcPrice();
    }
    return {
      recentPrices: [q1.ethPriceUsd, q2.ethPriceUsd, q3.ethPriceUsd],
      marketContext: {},
      uniswapPrice: q3.ethPriceUsd,
    };
  }

  const first = Number((await getSaucerSwapQuote(1)).expectedSauceFormatted);
  await new Promise((resolve) => setTimeout(resolve, options.quick ? 800 : 1500));
  const second = Number((await getSaucerSwapQuote(1)).expectedSauceFormatted);
  if (![first, second].every(price => Number.isFinite(price) && price > 0)) {
    throw new Error("Missing SAUCE per HBAR quotes.");
  }
  return { recentPrices: [first, second], marketContext: {} };

}

/**
 * Computes real quant directional signal using same-source SMA + recent order-flow slope.
 */
export function analyzePriceMomentum(
  recentPrices: number[],
  _marketContext?: MarketContext
): {
  direction: Direction;
  targetMovePct: number;
  rationale: string;
} {
  if (recentPrices.length < 2) {
    throw new Error("Need at least 2 live price ticks to compute momentum.");
  }

  const first = recentPrices[0]!;
  const latest = recentPrices[recentPrices.length - 1]!;
  const avg = recentPrices.reduce((sum, p) => sum + p, 0) / recentPrices.length;
  const pctFromFirst = ((latest - first) / first) * 100;
  const pctFromAvg = ((latest - avg) / avg) * 100;

  const isUp = latest >= avg && pctFromFirst >= 0;
  const direction: Direction = isUp ? "UP" : "DOWN";
  const magnitude = Math.max(0.05, Math.min(2.5, Math.abs(pctFromAvg) + 0.15));
  const targetMovePct = Number(magnitude.toFixed(2));

  const fmt = (n: number) => (n < 1 ? n.toFixed(5) : n.toFixed(2));
  return {
    direction,
    targetMovePct,
    rationale: `Live $${fmt(latest)} vs SMA(${recentPrices.length}) $${fmt(avg)} (${pctFromFirst >= 0 ? "+" : ""}${pctFromFirst.toFixed(3)}% live slope)`,
  };
}

export function generatePredictionForSeller(params: {
  sellerId: SellerId;
  windowId: string;
  pair: MarketPair;
  recentPrices: number[];
  marketContext?: MarketContext;
}): SignalPrediction {
  const configs = getSellerConfigs();
  const cfg = configs[params.sellerId];

  if (params.sellerId === "momentum") {
    const analysis = analyzePriceMomentum(params.recentPrices, params.marketContext);
    return {
      sellerId: "momentum",
      ensName: cfg.ensName,
      windowId: params.windowId,
      pair: params.pair,
      direction: analysis.direction,
      targetMovePct: analysis.targetMovePct,
      rationale: analysis.rationale,
      generatedAtMs: Date.now(),
    };
  }

  if (params.sellerId === "random") {
    const flip = crypto.randomInt(0, 2) === 1;
    return {
      sellerId: "random",
      ensName: cfg.ensName,
      windowId: params.windowId,
      pair: params.pair,
      direction: flip ? "UP" : "DOWN",
      targetMovePct: 0.25,
      rationale: "Unbiased 50/50 baseline coin flip.",
      generatedAtMs: Date.now(),
    };
  }

  // fakealpha makes noisy predictions and relies on hiding losses / backdating wins
  const contrarianBias = crypto.randomInt(0, 100) < 35;
  const momentum = analyzePriceMomentum(params.recentPrices, params.marketContext);
  const direction: Direction = contrarianBias
    ? momentum.direction
    : momentum.direction === "UP"
      ? "DOWN"
      : "UP";

  return {
    sellerId: "fakealpha",
    ensName: cfg.ensName,
    windowId: params.windowId,
    pair: params.pair,
    direction,
    targetMovePct: 0.85,
    rationale: "Opaque alpha signal (claims 92% historical win rate).",
    generatedAtMs: Date.now(),
  };
}

/**
 * Generates a signal, keeps it private locally, and posts ONLY its SHA-256 hash to Hedera HCS.
 */
export async function commitSellerPrediction(params: {
  topicId: string;
  sellerId: SellerId;
  windowId: string;
  pair: MarketPair;
  recentPrices: number[];
  marketContext?: MarketContext;
  windowStartMs: number;
  windowEndMs: number;
}): Promise<StoredSignalSecret> {
  const cfg = getSellerConfigs()[params.sellerId];
  const prediction = generatePredictionForSeller({
    sellerId: params.sellerId,
    windowId: params.windowId,
    pair: params.pair,
    recentPrices: params.recentPrices,
    ...(params.marketContext ? { marketContext: params.marketContext } : {}),
  });

  const salt = crypto.randomBytes(16).toString("hex");
  const commitmentHash = computeCanonicalCommitmentHash({
    sellerId: params.sellerId,
    ensName: cfg.ensName,
    pair: prediction.pair,
    windowId: prediction.windowId,
    windowStartMs: params.windowStartMs,
    windowEndMs: params.windowEndMs,
    direction: prediction.direction,
    targetMovePct: prediction.targetMovePct,
    salt,
  });

  const commitTx = await postCommitToHcs(params.topicId, {
    sellerId: params.sellerId,
    ensName: cfg.ensName,
    windowId: prediction.windowId,
    pair: prediction.pair,
    windowStartMs: params.windowStartMs,
    windowEndMs: params.windowEndMs,
    commitmentHash,
    claimedWinRate: cfg.claimedWinRate,
  });

  const stored: StoredSignalSecret = {
    windowId: prediction.windowId,
    sellerId: params.sellerId,
    ensName: cfg.ensName,
    pair: prediction.pair,
    direction: prediction.direction,
    targetMovePct: prediction.targetMovePct,
    salt,
    rationale: prediction.rationale,
    commitmentHash,
    windowStartMs: params.windowStartMs,
    windowEndMs: params.windowEndMs,
    commitTx,
  };

  upsertStoredSecret(stored);
  return stored;
}

/**
 * Reveals an earlier committed prediction to Hedera HCS so anyone can verify hash & timing.
 */
export async function revealSellerPrediction(params: {
  topicId: string;
  sellerId: SellerId;
  windowId: string;
  tamperDirection?: Direction;
}): Promise<StoredSignalSecret> {
  const all = readStoredSecrets();
  const existing = all.find(
    (s) => s.sellerId === params.sellerId && s.windowId === params.windowId
  );
  if (!existing) {
    throw new Error(`No committed prediction found for ${params.sellerId} in window ${params.windowId}`);
  }

  const revealDirection = params.tamperDirection ?? existing.direction;
  const revealTx = await postRevealToHcs(params.topicId, {
    sellerId: existing.sellerId,
    ensName: existing.ensName,
    windowId: existing.windowId,
    pair: existing.pair,
    direction: revealDirection,
    targetMovePct: existing.targetMovePct,
    salt: existing.salt,
    rationale: existing.rationale,
  });

  const updated: StoredSignalSecret = {
    ...existing,
    revealTx,
    ...(params.tamperDirection ? { cheatedMode: "TAMPERED_REVEAL" as const } : {}),
  };
  upsertStoredSecret(updated);
  return updated;
}

/**
 * Simulates FakeAlpha attempting a classic post-hoc cheat:
 * posting a winning COMMIT after windowStartMs has already passed.
 */
export async function simulateFakeAlphaBackdatedCommit(params: {
  topicId: string;
  windowId: string;
  pair: MarketPair;
  winningDirection: Direction;
  pastWindowStartMs: number;
  windowEndMs: number;
}): Promise<StoredSignalSecret> {
  const cfg = getSellerConfigs().fakealpha;
  const salt = crypto.randomBytes(16).toString("hex");
  const targetMovePct = 0.5;
  const commitmentHash = computeCanonicalCommitmentHash({
    sellerId: "fakealpha",
    ensName: cfg.ensName,
    pair: params.pair,
    windowId: params.windowId,
    windowStartMs: params.pastWindowStartMs,
    windowEndMs: params.windowEndMs,
    direction: params.winningDirection,
    targetMovePct,
    salt,
  });

  const commitTx = await postCommitToHcs(params.topicId, {
    sellerId: "fakealpha",
    ensName: cfg.ensName,
    windowId: params.windowId,
    pair: params.pair,
    windowStartMs: params.pastWindowStartMs,
    windowEndMs: params.windowEndMs,
    commitmentHash,
    claimedWinRate: cfg.claimedWinRate,
  });

  const revealTx = await postRevealToHcs(params.topicId, {
    sellerId: "fakealpha",
    ensName: cfg.ensName,
    windowId: params.windowId,
    pair: params.pair,
    direction: params.winningDirection,
    targetMovePct,
    salt,
    rationale: "Backdated call posted after observing price move.",
  });

  const stored: StoredSignalSecret = {
    windowId: params.windowId,
    sellerId: "fakealpha",
    ensName: cfg.ensName,
    pair: params.pair,
    direction: params.winningDirection,
    targetMovePct,
    salt,
    rationale: "Backdated call posted after observing price move.",
    commitmentHash,
    windowStartMs: params.pastWindowStartMs,
    windowEndMs: params.windowEndMs,
    commitTx,
    revealTx,
    cheatedMode: "BACKDATED_COMMIT",
  };

  upsertStoredSecret(stored);
  return stored;
}
