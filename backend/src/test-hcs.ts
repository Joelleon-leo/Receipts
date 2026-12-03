import {
  buildHashScanTopicUrl,
  ensureHcsTopicId,
  fetchMirrorTopicMessages,
  getHederaHbarBalance,
  verifyCommitAndReveal,
} from "./hcs.js";
import {
  commitSellerPrediction,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
} from "./sellers.js";

/**
 * Fetches real live ETH/USD price samples from Pyth Hermes / Coinbase public API
 * (no API key needed; used before Feature 3 wires in Uniswap Trading API).
 */
async function fetchLiveEthPriceSamples(): Promise<number[]> {
  const res = await fetch(
    "https://api.coinbase.com/v2/prices/ETH-USD/spot",
    { headers: { accept: "application/json" } }
  );
  if (!res.ok) {
    throw new Error(`Failed to fetch live ETH-USD spot price: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { data?: { amount?: string } };
  const spot = Number(body.data?.amount);
  if (!Number.isFinite(spot) || spot <= 0) {
    throw new Error("Invalid ETH-USD spot price received from Coinbase.");
  }

  // Sample two quick live spot checks 1.2s apart so ticks reflect genuine live observations
  await new Promise((resolve) => setTimeout(resolve, 1200));
  const res2 = await fetch(
    "https://api.coinbase.com/v2/prices/ETH-USD/spot",
    { headers: { accept: "application/json" } }
  );
  const body2 = (await res2.json()) as { data?: { amount?: string } };
  const spot2 = Number(body2.data?.amount) || spot;

  return [spot, spot2];
}

async function main(): Promise<void> {
  console.log("=== Feature 1 Real Test: Hedera HCS Commit-Then-Reveal ===");

  // 1. Verify live Hedera Testnet account balance
  const balance = await getHederaHbarBalance();
  console.log(`Hedera Account: ${balance.accountId} | Balance: ${balance.hbars}`);

  // 2. Create or reuse HCS Topic
  const topicId = await ensureHcsTopicId();
  console.log(`HCS Topic ID: ${topicId}`);
  console.log(`Topic Explorer: ${buildHashScanTopicUrl(topicId)}`);

  // 3. Fetch real live ETH-USD ticks (zero dummy data)
  const livePrices = await fetchLiveEthPriceSamples();
  console.log(`Live ETH-USD ticks: ${livePrices.map((p) => `$${p.toFixed(2)}`).join(" -> ")}`);

  const now = Date.now();
  const honestWindowId = `ETH-USDC-TEST-${now}`;
  // Set windowStart 25 seconds ahead so real Hedera consensus timestamp lands strictly BEFORE windowStart
  const honestWindowStart = now + 25_000;
  const honestWindowEnd = honestWindowStart + 60_000;

  // 4. Honest Momentum Bot COMMITS before windowStart
  console.log("\n[1/4] Momentum bot posting SHA-256 COMMIT to Hedera HCS...");
  const momentumCommit = await commitSellerPrediction({
    topicId,
    sellerId: "momentum",
    windowId: honestWindowId,
    pair: "ETH/USDC",
    recentPrices: livePrices,
    windowStartMs: honestWindowStart,
    windowEndMs: honestWindowEnd,
  });
  console.log(`  Commit Hash: ${momentumCommit.commitmentHash}`);
  console.log(`  Sequence #:  ${momentumCommit.commitTx.sequenceNumber}`);
  console.log(`  HashScan Tx: ${momentumCommit.commitTx.hashScanTxUrl}`);

  // 5. Honest Momentum Bot REVEALS
  console.log("\n[2/4] Momentum bot posting REVEAL to Hedera HCS...");
  const momentumReveal = await revealSellerPrediction({
    topicId,
    sellerId: "momentum",
    windowId: honestWindowId,
  });
  console.log(`  Revealed:    ${momentumReveal.direction} (${momentumReveal.targetMovePct}%)`);
  console.log(`  Sequence #:  ${momentumReveal.revealTx?.sequenceNumber}`);
  console.log(`  HashScan Tx: ${momentumReveal.revealTx?.hashScanTxUrl}`);

  // 6. FakeAlpha Cheater Bot attempts a BACKDATED commit (windowStart already in the past!)
  const cheatWindowId = `ETH-USDC-CHEAT-${now}`;
  console.log("\n[3/4] FakeAlpha bot attempting a BACKDATED commit (after windowStart)...");
  const fakeAlphaCheat = await simulateFakeAlphaBackdatedCommit({
    topicId,
    windowId: cheatWindowId,
    pair: "ETH/USDC",
    winningDirection: "UP",
    pastWindowStartMs: now - 30_000, // Window supposedly opened 30s ago!
    windowEndMs: now + 30_000,
  });
  console.log(`  Cheat Commit Seq #: ${fakeAlphaCheat.commitTx.sequenceNumber}`);
  console.log(`  HashScan Tx:        ${fakeAlphaCheat.commitTx.hashScanTxUrl}`);

  // 7. Read back from Hedera Mirror Node and verify both
  console.log("\n[4/4] Reading messages from Hedera Mirror Node & verifying...");
  await new Promise((resolve) => setTimeout(resolve, 2500));
  const messages = await fetchMirrorTopicMessages(topicId, { limit: 50 });

  const mCommit = messages.find(
    (m) => m.parsed?.type === "COMMIT" && m.parsed.windowId === honestWindowId && m.parsed.sellerId === "momentum"
  );
  const mReveal = messages.find(
    (m) => m.parsed?.type === "REVEAL" && m.parsed.windowId === honestWindowId && m.parsed.sellerId === "momentum"
  );
  if (!mCommit) throw new Error("Momentum commit not yet visible on Mirror Node.");
  const mVerdict = verifyCommitAndReveal(mCommit, mReveal ?? null);
  console.log(`  Momentum Verdict:  ${mVerdict.valid ? "PASS" : "FAIL"} — ${mVerdict.reason}`);

  const fCommit = messages.find(
    (m) => m.parsed?.type === "COMMIT" && m.parsed.windowId === cheatWindowId && m.parsed.sellerId === "fakealpha"
  );
  const fReveal = messages.find(
    (m) => m.parsed?.type === "REVEAL" && m.parsed.windowId === cheatWindowId && m.parsed.sellerId === "fakealpha"
  );
  if (!fCommit) throw new Error("FakeAlpha commit not yet visible on Mirror Node.");
  const fVerdict = verifyCommitAndReveal(fCommit, fReveal ?? null);
  console.log(`  FakeAlpha Verdict: ${fVerdict.valid ? "PASS" : "CAUGHT CHEATER"} — ${fVerdict.reason}`);

  if (!mVerdict.valid || fVerdict.valid) {
    throw new Error("Unexpected verification result in Feature 1 HCS test!");
  }

  console.log("\n✅ Feature 1 PASSED: Real Hedera HCS commit-reveal & cheater detection verified!");
}

main().catch((err) => {
  console.error("\n❌ Test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
