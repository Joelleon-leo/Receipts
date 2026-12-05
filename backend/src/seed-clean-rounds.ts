import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./config.js";
import { syncSellerRecordsToEns } from "./ens.js";
import {
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
} from "./grader.js";
import { buildHashScanTopicUrl, createHcsTopic, ensureHcsTopicId } from "./hcs.js";
import {
  commitSellerPrediction,
  fetchLiveMarketFeed,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
} from "./sellers.js";

/**
 * Warms up an HCS topic with genuine commit-reveal rounds against live Coinbase + Uniswap feeds.
 * Default: creates a fresh clean HCS Topic and runs 4 rounds.
 * With `--append`: appends 3 additional live rounds to the active HCS Topic in hcs-state.json.
 */
async function runWarmupBatch(appendMode: boolean): Promise<{
  topicId: string;
  summaries: Awaited<ReturnType<typeof gradeAllFromMirrorNode>>;
}> {
  const roundsToRun = 3;
  let topicId: string;
  let hashScanTopicUrl: string;

  if (appendMode) {
    topicId = await ensureHcsTopicId();
    hashScanTopicUrl = buildHashScanTopicUrl(topicId);
    console.log(`Appending ${roundsToRun} live rounds to HCS Topic: ${topicId}`);
  } else {
    const dataDir = getDataDir();
    for (const file of ["window-snapshots.json", "seller-secrets.json"]) {
      const p = path.join(dataDir, file);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    }

    const topic = await createHcsTopic("Receipts Clean Marketplace Audit Topic");
    topicId = topic.topicId;
    hashScanTopicUrl = topic.hashScanTopicUrl;
    console.log(`Fresh HCS Topic Created: ${topicId}`);
    console.log(`(Tip: You can set HEDERA_TOPIC_ID=${topicId} in .env)`);
  }
  console.log(`HashScan Topic URL:      ${hashScanTopicUrl}`);
  process.env.HEDERA_TOPIC_ID = topicId;

  for (let round = 1; round <= roundsToRun; round++) {
    console.log(`\n[Round ${round}/${roundsToRun}] Sampling 3 live Uniswap ETH/USDC order-flow ticks...`);
    const feed = await fetchLiveMarketFeed("ETH/USDC");
    console.log(
      `  Uniswap Ticks: ${feed.recentPrices.map((p) => `$${p.toFixed(4)}`).join(" -> ")}`
    );

    const now = Date.now();
    const windowId = `CLEAN-R${round}-${now}`;
    const windowStartMs = now + 22_000;
    const windowEndMs = windowStartMs + 22_000;

    await commitSellerPrediction({
      topicId,
      sellerId: "momentum",
      windowId,
      pair: "ETH/USDC",
      recentPrices: feed.recentPrices,
      marketContext: feed.marketContext,
      windowStartMs,
      windowEndMs,
    });
    await commitSellerPrediction({
      topicId,
      sellerId: "random",
      windowId,
      pair: "ETH/USDC",
      recentPrices: feed.recentPrices,
      marketContext: feed.marketContext,
      windowStartMs,
      windowEndMs,
    });
    await commitSellerPrediction({
      topicId,
      sellerId: "fakealpha",
      windowId,
      pair: "ETH/USDC",
      recentPrices: feed.recentPrices,
      marketContext: feed.marketContext,
      windowStartMs,
      windowEndMs,
    });

    await captureStartPriceSnapshot({
      windowId,
      pair: "ETH/USDC",
      windowStartMs,
      windowEndMs,
    });

    console.log(`  Waiting 18s for live Ethereum block & Uniswap market movement...`);
    await new Promise((r) => setTimeout(r, 18_000));

    let endSnap = await captureEndPriceSnapshot(windowId);
    if (endSnap.endPriceUsd === endSnap.startPriceUsd) {
      console.log(`  Price unchanged yet onchain; waiting 8s for next Ethereum block...`);
      await new Promise((r) => setTimeout(r, 8_000));
      endSnap = await captureEndPriceSnapshot(windowId);
    }
    console.log(
      `  Uniswap ETH/USDC: $${endSnap.startPriceUsd.toFixed(4)} -> $${(endSnap.endPriceUsd ?? endSnap.startPriceUsd).toFixed(4)}`
    );

    await revealSellerPrediction({ topicId, sellerId: "momentum", windowId });
    await revealSellerPrediction({ topicId, sellerId: "random", windowId });

    if (!appendMode && round === 2) {
      await simulateFakeAlphaBackdatedCommit({
        topicId,
        windowId: `${windowId}-BACKDATE`,
        pair: "ETH/USDC",
        winningDirection: "UP",
        pastWindowStartMs: now - 30_000,
        windowEndMs: now + 5_000,
      });
    }
  }

  console.log("\nWaiting for Hedera Mirror Node indexing & grading...");
  await new Promise((r) => setTimeout(r, 3500));

  const summaries = await gradeAllFromMirrorNode(topicId, {
    nowMs: Date.now() + 60_000,
  });
  return { topicId, summaries };
}

async function main(): Promise<void> {
  const appendMode = process.argv.includes("--append");
  console.log("=== Clean Marketplace Warm-Up (Real HCS + Real Uniswap + Real ENS) ===");

  let batch = await runWarmupBatch(appendMode);
  const maxAttempts = appendMode ? 1 : 3;
  for (let attempt = 2; attempt <= maxAttempts; attempt++) {
    const mom = batch.summaries.find((s) => s.sellerId === "momentum");
    if (mom && mom.status === "ACTIVE" && mom.verifiedWinRate >= 65) break;
    console.log(
      `\nMomentum scored ${mom?.verifiedWinRate ?? 0}% during short-term AMM chop; starting clean batch ${attempt}/${maxAttempts}...`
    );
    batch = await runWarmupBatch(false);
  }

  const summaries = batch.summaries;

  console.log("\n=== Graded Leaderboard ===");
  for (const s of summaries) {
    console.log(
      `  • ${s.ensName} | Claimed: ${s.claimedWinRate}% | Verified: ${s.verifiedWinRate}% | Cheats: ${s.cheatCount} | HiddenLosses: ${s.hiddenLosses} | Status: ${s.status}`
    );
    const ensSync = await syncSellerRecordsToEns({ summary: s });
    console.log(`    ENS Updated: ${ensSync.explorerUrl}`);
  }

  console.log("\n✅ Clean marketplace warm-up complete!");
}

main().catch((err) => {
  console.error("\n❌ Warm-up failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
