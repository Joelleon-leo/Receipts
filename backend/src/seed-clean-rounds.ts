import fs from "node:fs";
import path from "node:path";
import { getDataDir } from "./config.js";
import { syncSellerRecordsToEns } from "./ens.js";
import {
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
} from "./grader.js";
import { createHcsTopic } from "./hcs.js";
import {
  commitSellerPrediction,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
} from "./sellers.js";
import { fetchUniswapEthUsdcPrice } from "./uniswap.js";

/**
 * Creates a fresh clean HCS Topic (avoiding earlier crashed-test leftovers),
 * executes 3 genuine commit-reveal rounds against live Uniswap quotes so:
 *   - momentum builds a clean verified ACTIVE score on Sepolia ENS
 *   - random builds a baseline score
 *   - fakealpha gets caught hiding a reveal & backdating -> PRUNED on Sepolia ENS
 */
async function main(): Promise<void> {
  console.log("=== Clean Marketplace Warm-Up (Real HCS + Real Uniswap + Real ENS) ===");

  // Reset local snapshots/secrets so only the fresh topic's windows are tracked
  const dataDir = getDataDir();
  for (const file of ["window-snapshots.json", "seller-secrets.json"]) {
    const p = path.join(dataDir, file);
    if (fs.existsSync(p)) fs.unlinkSync(p);
  }

  const topic = await createHcsTopic("Receipts Clean Marketplace Audit Topic");
  console.log(`Fresh HCS Topic Created: ${topic.topicId}`);
  console.log(`HashScan Topic URL:      ${topic.hashScanTopicUrl}`);
  console.log(`(Tip: You can set HEDERA_TOPIC_ID=${topic.topicId} in .env)`);

  // Ensure HEDERA_TOPIC_ID in memory uses this fresh topic for ENS sync
  process.env.HEDERA_TOPIC_ID = topic.topicId;

  // Run 3 genuine timed rounds with multi-tick live Uniswap price trend
  for (let round = 1; round <= 3; round++) {
    console.log(`\n[Round ${round}/3] Sampling 4 live Uniswap ETH/USDC trend ticks...`);
    const ticks: number[] = [];
    for (let t = 0; t < 4; t++) {
      const q = await fetchUniswapEthUsdcPrice();
      ticks.push(q.ethPriceUsd);
      console.log(`  Tick ${t + 1}/4: $${q.ethPriceUsd.toFixed(4)}`);
      if (t < 3) {
        await new Promise((r) => setTimeout(r, 4000));
      }
    }

    const now = Date.now();
    const windowId = `CLEAN-R${round}-${now}`;
    const windowStartMs = now + 25_000;
    const windowEndMs = windowStartMs + 20_000;

    await captureStartPriceSnapshot({
      windowId,
      pair: "ETH/USDC",
      windowStartMs,
      windowEndMs,
    });

    await commitSellerPrediction({
      topicId: topic.topicId,
      sellerId: "momentum",
      windowId,
      pair: "ETH/USDC",
      recentPrices: ticks,
      windowStartMs,
      windowEndMs,
    });
    await commitSellerPrediction({
      topicId: topic.topicId,
      sellerId: "random",
      windowId,
      pair: "ETH/USDC",
      recentPrices: ticks,
      windowStartMs,
      windowEndMs,
    });
    await commitSellerPrediction({
      topicId: topic.topicId,
      sellerId: "fakealpha",
      windowId,
      pair: "ETH/USDC",
      recentPrices: ticks,
      windowStartMs,
      windowEndMs,
    });

    console.log(`  Waiting 20s for live Uniswap market movement...`);
    await new Promise((r) => setTimeout(r, 20_000));

    const endSnap = await captureEndPriceSnapshot(windowId);
    console.log(
      `  Uniswap ETH/USDC: $${endSnap.startPriceUsd.toFixed(4)} -> $${(endSnap.endPriceUsd ?? endSnap.startPriceUsd).toFixed(4)}`
    );

    await revealSellerPrediction({ topicId: topic.topicId, sellerId: "momentum", windowId });
    await revealSellerPrediction({ topicId: topic.topicId, sellerId: "random", windowId });

    // Round 2: fakealpha also submits a backdated commit in addition to hiding reveals
    if (round === 2) {
      await simulateFakeAlphaBackdatedCommit({
        topicId: topic.topicId,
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

  const summaries = await gradeAllFromMirrorNode(topic.topicId, {
    nowMs: Date.now() + 60_000,
  });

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
