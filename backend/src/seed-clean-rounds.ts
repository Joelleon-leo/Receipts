import { syncSellerRecordsToEns } from "./ens.js";
import {
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
  scheduleLiveForecastWindow,
} from "./grader.js";
import { buildHashScanTopicUrl, ensureHcsTopicId } from "./hcs.js";
import {
  commitSellerPrediction,
  fetchLiveMarketFeed,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
} from "./sellers.js";

async function runWarmupBatch() {
  const roundsToRun = 3;
  if (!process.env.HEDERA_TOPIC_ID?.trim()) throw new Error("Set HEDERA_TOPIC_ID to the public scoring topic before collecting rounds.");
  const topicId = await ensureHcsTopicId();
  console.log("Appending scheduled rounds to", buildHashScanTopicUrl(topicId));
  for (let round = 1; round <= roundsToRun; round++) {
    console.log(`\n[Round ${round}/${roundsToRun}] Sampling 3 live Uniswap ETH/USDC order-flow ticks...`);
    const feed = await fetchLiveMarketFeed("ETH/USDC");
    console.log(
      `  Uniswap Ticks: ${feed.recentPrices.map((p) => `$${p.toFixed(4)}`).join(" -> ")}`
    );

    const now = Date.now();
    const windowId = `CLEAN-R${round}-${now}`;
    const { windowStartMs, windowEndMs } = scheduleLiveForecastWindow(now);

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

    await new Promise((resolve) => setTimeout(resolve, Math.max(0, windowStartMs - Date.now())));
    await captureStartPriceSnapshot({
      windowId,
      pair: "ETH/USDC",
      windowStartMs,
      windowEndMs,
    });

    await new Promise((resolve) => setTimeout(resolve, Math.max(0, windowEndMs - Date.now())));
    const endSnap = await captureEndPriceSnapshot(windowId);
    console.log(
      `  Uniswap ETH/USDC: $${endSnap.startPriceUsd.toFixed(4)} -> $${(endSnap.endPriceUsd ?? endSnap.startPriceUsd).toFixed(4)}`
    );

    await revealSellerPrediction({ topicId, sellerId: "momentum", windowId });
    await revealSellerPrediction({ topicId, sellerId: "random", windowId });

    if (round === 2) {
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

  const summaries = await gradeAllFromMirrorNode(topicId);
  return { topicId, summaries };
}

async function main(): Promise<void> {
  const { summaries } = await runWarmupBatch();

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
