import {
  ensureEnsFleetSubnames,
  resolveAllSellersFromEns,
  syncSellerRecordsToEns,
} from "./ens.js";
import { gradeAllFromMirrorNode } from "./grader.js";
import { ensureHcsTopicId } from "./hcs.js";

async function main(): Promise<void> {
  console.log("=== Feature 4 Real Test: ENSv2 Subtree & Live Score/Prune Records (Sepolia) ===");

  // 1. Deploy/attach ENSv2 subregistry on receipts-agent.eth & create agent subnames if needed
  console.log("\n[1/3] Ensuring ENSv2 subregistry & agent subnames on Ethereum Sepolia...");
  const fleet = await ensureEnsFleetSubnames();
  console.log(`  Parent Domain: ${fleet.parent}`);
  console.log(
    `  Subregistry Txs: ${fleet.subregistryTxHashes.length ? fleet.subregistryTxHashes.join(", ") : "already configured"}`
  );
  console.log(
    `  Created Subnames: ${
      fleet.createdSubnames.length
        ? fleet.createdSubnames.map((s) => `${s.ensName} (${s.txHash})`).join(", ")
        : "all 3 already registered"
    }`
  );

  // 2. Grade real Hedera Mirror Node rounds & write live scores/pruning flags to Sepolia ENS
  console.log("\n[2/3] Grading Mirror Node rounds & syncing ENSIP-26/31 records via multicall...");
  const topicId = await ensureHcsTopicId();
  const summaries = await gradeAllFromMirrorNode(topicId);

  for (const summary of summaries) {
    const tx = await syncSellerRecordsToEns({ summary });
    console.log(
      `  Synced ${tx.ensName} -> verified=${summary.verifiedWinRate}%, status=${summary.status} | Tx: ${tx.explorerUrl}`
    );
  }

  // 3. Resolve all 3 sellers back live from Sepolia RPC (zero hardcoding!)
  console.log("\n[3/3] Resolving live ENSv2 text records from Sepolia...");
  const profiles = await resolveAllSellersFromEns();
  for (const p of profiles) {
    console.log(
      `  • ${p.ensName} | Addr: ${p.resolvedAddress} | Verified: ${p.verifiedWinRate}% | Cheats: ${p.cheatCount} | Status: ${p.status} | Endpoint: ${p.endpoint} | Pay: ${p.paymentPreference}`
    );
    console.log(`    ENS App: ${p.ensAppUrl}`);
  }

  const missingEndpoint = profiles.find((p) => !p.endpoint || !p.hcsTopic || !p.paymentPreference);
  if (missingEndpoint) {
    throw new Error(`ENS profile incomplete for ${missingEndpoint.ensName}`);
  }

  console.log("\n✅ Feature 4 PASSED: Real ENSv2 subnames & ENSIP-26/31 records written and resolved on Sepolia!");
}

main().catch((err) => {
  console.error("\n❌ Test failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
