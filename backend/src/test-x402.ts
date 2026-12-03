import { decodePaymentRequiredHeader } from "@x402/core/http";
import { getX402Config } from "./config.js";
import { payAndFetchSignal } from "./x402Client.js";
import { startX402Server } from "./x402Server.js";

async function main(): Promise<void> {
  console.log("=== Feature 2 Real Test: x402 Paid Signal API (Hedera Testnet + Blocky402) ===");
  const cfg = getX402Config();
  console.log(`Facilitator: ${cfg.facilitatorUrl}`);
  console.log(`PayTo:       ${cfg.payToAccount} (${cfg.priceHbar} HBAR = ${cfg.priceTinybars} tinybars)`);

  // Start server on ephemeral port 0 so test never collides with a running dev server
  const { server, baseUrl } = await startX402Server(0);
  const targetUrl = `${baseUrl}/api/signal/momentum?pair=ETH/USDC`;
  console.log(`Test Server: ${baseUrl}`);

  try {
    // 1. Verify unpaid request returns HTTP 402 with real PaymentRequired header
    console.log("\n[1/2] Sending UNPAID request (expecting HTTP 402 Payment Required)...");
    const unpaidRes = await fetch(targetUrl);
    console.log(`  Status: ${unpaidRes.status} ${unpaidRes.statusText}`);

    if (unpaidRes.status !== 402) {
      throw new Error(`Expected HTTP 402 for unpaid request, got ${unpaidRes.status}`);
    }

    const reqHeader = unpaidRes.headers.get("PAYMENT-REQUIRED");
    if (!reqHeader) {
      throw new Error("Missing PAYMENT-REQUIRED header on 402 response.");
    }
    const paymentRequired = decodePaymentRequiredHeader(reqHeader);
    console.log(`  x402 Version: ${paymentRequired.x402Version}`);
    console.log(`  Accepted Payment Option:`, JSON.stringify(paymentRequired.accepts[0]));

    // 2. Pay with real @x402/fetch + @x402/hedera + Blocky402 facilitator
    console.log("\n[2/2] Sending PAID request via @x402/fetch -> Blocky402 -> Hedera Testnet...");
    const result = await payAndFetchSignal(targetUrl);

    console.log(`  Status:           200 OK`);
    console.log(`  Seller ENS:       ${result.payload.signal.ensName}`);
    console.log(`  Window ID:        ${result.payload.signal.windowId}`);
    console.log(`  Unlocked Signal:  ${result.payload.signal.pair} -> ${result.payload.signal.direction} (${result.payload.signal.targetMovePct}%)`);
    console.log(`  Rationale:        ${result.payload.signal.rationale}`);
    console.log(`  HCS Commit Hash:  ${result.payload.signal.commitmentHash}`);
    console.log(`  HCS Commit Tx:    ${result.payload.signal.commitTx.hashScanTxUrl}`);
    console.log(`  x402 Settle Tx:   ${result.settlement?.transaction ?? "(none)"}`);
    console.log(`  x402 HashScan Tx: ${result.settlement?.hashScanTxUrl ?? "(none)"}`);

    if (!result.settlement?.success || !result.settlement.transaction) {
      throw new Error("Expected real onchain Hedera settlement transaction from Blocky402.");
    }

    console.log("\n✅ Feature 2 PASSED: Real HTTP 402 challenge -> Blocky402 Hedera settlement -> unlocked HCS signal!");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main().catch((err) => {
  console.error("\n❌ Test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
