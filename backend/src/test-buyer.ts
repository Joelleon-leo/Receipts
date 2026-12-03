import { runBuyerAgent } from "./buyerAgent.js";
import { syncSellerRecordsToEns } from "./ens.js";
import { ensureHcsTopicId } from "./hcs.js";
import { startX402Server } from "./x402Server.js";

async function main(): Promise<void> {
  console.log("=== Feature 5 Real Test: Groq Buyer Agent + Guardrails + SaucerSwap & Uniswap ===");

  // Ensure momentum has an ACTIVE verified >= 65% record on ENS before testing Buyer Agent flow,
  // OR verify with real live ENS data from Sepolia!
  // Note: If momentum was pruned by earlier test crashes, seed-clean-rounds resets to a clean topic.
  const topicId = await ensureHcsTopicId();
  console.log(`Using HCS Topic: ${topicId}`);

  const { server, baseUrl } = await startX402Server(0);
  console.log(`Local x402 gateway started at ${baseUrl}`);

  try {
    // Test 1: Run Buyer Agent with BOTH venues -> SaucerSwap Testnet + Uniswap Trading API!
    console.log("\n[1/2] Running Groq Buyer Agent (venuePreference=BOTH -> SaucerSwap + Uniswap, humanApproved=true)...");
    const result = await runBuyerAgent(
      {
        pair: "HBAR/SAUCE",
        tradeAmount: 1,
        venuePreference: "BOTH",
        humanApproved: true,
        endpointBaseOverride: baseUrl,
      },
      (step) => {
        console.log(`  [${step.step}] ${step.detail}${step.txUrl ? ` (${step.txUrl})` : ""}`);
      }
    );

    console.log(`\n  Result Status:   ${result.status}`);
    console.log(`  Groq Reasoning:  ${result.groqReasoning}`);
    console.log(`  x402 Settlement: ${result.paidSignal?.settlement?.hashScanTxUrl ?? "(none)"}`);
    console.log(`  SaucerSwap Tx:   ${result.saucerSwap?.hashScanTxUrl ?? "(none)"}`);
    console.log(`  Uniswap Tx:      ${result.uniswapSwap?.baseScanTxUrl ?? "(none)"}`);
    console.log(`  HCS Audit Tx:    ${result.decisionAuditTx?.hashScanTxUrl ?? "(none)"}`);

    if (result.status === "ABORTED_NO_TRUSTED_SELLER") {
      throw new Error("Seller verifiedWinRate was below 65%. Run npm run seed:clean first.");
    }
    if (!result.saucerSwap?.transactionId || !result.uniswapSwap?.txHash || !result.decisionAuditTx?.transactionId) {
      throw new Error("Expected real SaucerSwap swap tx, Uniswap swap tx, and HCS decision audit tx!");
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Silence unused import warning if syncSellerRecordsToEns isn't invoked directly here
  void syncSellerRecordsToEns;
  console.log("\n✅ Feature 5 test script completed!");
}

main().catch((err) => {
  console.error("\n❌ Test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
