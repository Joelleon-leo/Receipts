import { initDatabase } from "./db.js";
import { resolveAllSellersFromEns } from "./ens.js";
import { gradeAllFromMirrorNode } from "./grader.js";
import {
  ensureHcsTopicId,
  fetchMirrorTopicMessages,
  verifyCommitAndReveal,
} from "./hcs.js";
import type { HcsCommitPayload, HcsRevealPayload, MirrorTopicMessage } from "./types.js";

function getArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && process.argv[idx + 1] && !process.argv[idx + 1]!.startsWith("--")) {
    return process.argv[idx + 1];
  }
  return undefined;
}

async function main(): Promise<void> {
  const benchmarkUrl = getArgValue("--benchmarks");
  let snapshots;
  if (benchmarkUrl) {
    const response = await fetch(benchmarkUrl);
    if (!response.ok) throw new Error("Benchmark export unavailable: " + response.status);
    snapshots = (await response.json()).snapshots;
    if (!Array.isArray(snapshots)) throw new Error("Expected a benchmark snapshot array.");
  } else {
    await initDatabase();
  }
  const topicId = getArgValue("--topic") || (await ensureHcsTopicId());
  const filterWindowId = getArgValue("--window");

  console.log("=== Receipts Independent Cryptographic Verifier ===");
  console.log(`Hedera Mirror Node Topic: ${topicId}`);
  if (filterWindowId) {
    console.log(`Window Filter:            ${filterWindowId}`);
  }

  const [messages, ensProfiles] = await Promise.all([
    fetchMirrorTopicMessages(topicId, { limit: 100, order: "asc", maxPages: Infinity }),
    resolveAllSellersFromEns(),
  ]);

  console.log(`Fetched ${messages.length} total HCS messages from Mirror Node.\n`);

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

  const summaries = await gradeAllFromMirrorNode(topicId, { messages, ...(snapshots ? { snapshots } : {}) });

  console.log("--- Gateway price snapshots + public HCS evidence vs. Sepolia ENSv2 records ---");
  let anyMismatch = false;
  for (const summary of summaries) {
    const ens = ensProfiles.find((e) => e.sellerId === summary.sellerId);
    const rateMatch = ens?.verifiedWinRate === summary.verifiedWinRate;
    const cheatMatch = ens?.cheatCount === summary.cheatCount;
    const statusMatch = ens?.status === summary.status;
    const parity = rateMatch && cheatMatch && statusMatch ? "MATCH" : "DRIFT";
    if (parity === "DRIFT") anyMismatch = true;

    console.log(
      `• ${summary.ensName}: recomputed=${summary.verifiedWinRate}% (${summary.wins}W/${summary.losses}L/${summary.hiddenLosses}NL, n=${summary.totalGraded}, cheats=${summary.cheatCount}, ${summary.status}) | ENS=${ens?.verifiedWinRate ?? "?"}% (cheats=${ens?.cheatCount ?? "?"}, ${ens?.status ?? "?"}) -> ${parity}`
    );
  }

  console.log("\n--- Cryptographic Commit-Reveal Proof Checks ---");
  const allRows = summaries.flatMap((s) => s.history);
  const targetRows = filterWindowId
    ? allRows.filter((r) => r.windowId === filterWindowId)
    : allRows.slice(-8);

  if (targetRows.length === 0) {
    console.log(
      filterWindowId
        ? `No graded rounds found matching window "${filterWindowId}".`
        : "No graded rounds recorded on this topic yet."
    );
  } else {
    for (const row of targetRows) {
      const key = `${row.sellerId}::${row.windowId}`;
      const cMsg = commits.get(key);
      const rMsg = reveals.get(key) ?? null;
      const proof = cMsg ? verifyCommitAndReveal(cMsg, rMsg) : null;
      console.log(
        `  [${row.verdict}] ${row.ensName} | ${row.windowId} (${row.pair}) | Seq #${row.commitSequenceNumber} (${row.commitConsensusTimestamp ?? row.commitConsensusIso}) | Timing=${proof?.committedBeforeWindowStart ? "BEFORE_START" : "LATE"} | SHA256=${proof?.hashMatches ? "MATCH" : "MISMATCH"} | ${row.reason}`
      );
    }
  }

  if (anyMismatch) {
    process.exitCode = 1;
    console.log(
      "\n⚠ Note: One or more ENSv2 text records differ from Mirror Node recomputation (run sync or seed:clean if stale)."
    );
  } else {
    console.log("\n✅ All Sepolia ENSv2 records match recomputation using HCS messages and gateway observations.");
  }
}

main().catch((err) => {
  console.error("❌ Verification failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
