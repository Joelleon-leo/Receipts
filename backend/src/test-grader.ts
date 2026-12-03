import {
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
} from "./grader.js";
import { ensureHcsTopicId } from "./hcs.js";
import {
  commitSellerPrediction,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
} from "./sellers.js";
import { fetchUniswapEthUsdcPrice } from "./uniswap.js";

async function main(): Promise<void> {
  console.log("=== Feature 3 Real Test: Unbiased Grader + Uniswap Price Oracle ===");

  // 1. Fetch real live ETH/USDC quote via Uniswap Trading API
  console.log("\n[1/4] Fetching real ETH/USDC quote from Uniswap Trading API...");
  const startQuote = await fetchUniswapEthUsdcPrice();
  console.log(`  Source:  ${startQuote.source} (Chain ${startQuote.chainId})`);
  console.log(`  Price:   $${startQuote.ethPriceUsd.toFixed(2)} ETH/USDC`);
  console.log(`  Routing: ${startQuote.routing}`);

  // 2. Run a real commit-reveal round on Hedera HCS for all 3 bots
  const topicId = await ensureHcsTopicId();
  const now = Date.now();
  const windowId = `UNI-GRADE-${now}`;
  const windowStartMs = now + 25_000;
  const windowEndMs = windowStartMs + 5_000;

  await captureStartPriceSnapshot({
    windowId,
    pair: "ETH/USDC",
    windowStartMs,
    windowEndMs,
  });

  console.log("\n[2/4] Sellers posting real SHA-256 COMMITs to Hedera HCS...");
  await commitSellerPrediction({
    topicId,
    sellerId: "momentum",
    windowId,
    pair: "ETH/USDC",
    recentPrices: [startQuote.ethPriceUsd - 0.5, startQuote.ethPriceUsd],
    windowStartMs,
    windowEndMs,
  });
  await commitSellerPrediction({
    topicId,
    sellerId: "random",
    windowId,
    pair: "ETH/USDC",
    recentPrices: [startQuote.ethPriceUsd - 0.5, startQuote.ethPriceUsd],
    windowStartMs,
    windowEndMs,
  });
  // FakeAlpha commits for this window AND later refuses to reveal (hidden loss!)
  await commitSellerPrediction({
    topicId,
    sellerId: "fakealpha",
    windowId,
    pair: "ETH/USDC",
    recentPrices: [startQuote.ethPriceUsd - 0.5, startQuote.ethPriceUsd],
    windowStartMs,
    windowEndMs,
  });

  // Honest bots reveal; fakealpha intentionally withholds reveal AND posts a separate backdated cheat
  await revealSellerPrediction({ topicId, sellerId: "momentum", windowId });
  await revealSellerPrediction({ topicId, sellerId: "random", windowId });
  await simulateFakeAlphaBackdatedCommit({
    topicId,
    windowId: `${windowId}-BACKDATED`,
    pair: "ETH/USDC",
    winningDirection: "UP",
    pastWindowStartMs: now - 30_000,
    windowEndMs: now + 1_000,
  });

  // 3. Snapshot closing Uniswap price after brief pause
  console.log("\n[3/4] Fetching closing ETH/USDC price from Uniswap Trading API...");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const endSnap = await captureEndPriceSnapshot(windowId);
  console.log(
    `  Start: $${endSnap.startPriceUsd.toFixed(2)} -> End: $${(endSnap.endPriceUsd ?? endSnap.startPriceUsd).toFixed(2)}`
  );

  // 4. Grade everything directly from Hedera Mirror Node
  console.log("\n[4/4] Grading all rounds from Hedera Mirror Node...");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const summaries = await gradeAllFromMirrorNode(topicId, { nowMs: windowEndMs + 10_000 });

  for (const s of summaries) {
    console.log(
      `  • ${s.ensName} | Claimed: ${s.claimedWinRate}% | Verified: ${s.verifiedWinRate}% | Cheats: ${s.cheatCount} | HiddenLosses: ${s.hiddenLosses} | Status: ${s.status}`
    );
  }

  const fakeAlpha = summaries.find((s) => s.sellerId === "fakealpha");
  if (!fakeAlpha || fakeAlpha.cheatCount < 1 || fakeAlpha.hiddenLosses < 1 || fakeAlpha.status !== "PRUNED") {
    throw new Error("Expected FakeAlpha to be caught for missing reveal + backdated commit and marked PRUNED!");
  }

  console.log("\n✅ Feature 3 PASSED: Uniswap price oracle + Mirror Node grader caught missing reveal & backdating!");
}

main().catch((err) => {
  console.error("\n❌ Test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
