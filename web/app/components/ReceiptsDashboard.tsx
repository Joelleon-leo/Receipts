"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  ExternalLink,
  FileCheck2,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wallet,
  X,
  XCircle,
} from "lucide-react";

const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL?.replace(/\/+$/, "") || "http://localhost:3001";

interface EnsProfile {
  sellerId: string;
  ensName: string;
  resolvedAddress: string | null;
  resolverAddress: string | null;
  capabilities: string | null;
  endpoint: string | null;
  hcsTopic: string | null;
  priceHbar: number | null;
  claimedWinRate: number | null;
  verifiedWinRate: number | null;
  cheatCount: number;
  status: "ACTIVE" | "PRUNED";
  paymentPreference: string | null;
  erc8004Ref: string | null;
  ensAppUrl: string;
}

interface GradedWindow {
  windowId: string;
  sellerId: string;
  pair: string;
  windowStartIso: string;
  windowEndIso: string;
  startPriceUsd: number | null;
  endPriceUsd: number | null;
  actualMovePct: number | null;
  actualDirection: string | null;
  predictedDirection: string | null;
  verdict: string;
  reason: string;
  commitSequenceNumber: number;
  commitConsensusIso: string;
  revealSequenceNumber: number | null;
  hashScanTopicUrl: string;
}

interface SellerRow {
  sellerId: string;
  ensName: string;
  displayName: string;
  claimedWinRate: number;
  verifiedWinRate: number;
  totalGraded: number;
  wins: number;
  losses: number;
  hiddenLosses: number;
  cheatCount: number;
  status: "ACTIVE" | "PRUNED";
  hcsTopicId: string;
  hashScanTopicUrl: string;
  history: GradedWindow[];
  ens: EnsProfile | null;
}

interface DecisionLog {
  sequenceNumber: number;
  consensusIso: string;
  hashScanTopicUrl: string;
  buyerEns: string;
  selectedSeller: string | null;
  rejectedSellers: Array<{ ensName: string; reason: string }>;
  x402TxHash?: string;
  routedVenue: string;
  swapTxHash?: string;
  summary: string;
  guardrails: {
    minWinRatePassed: boolean;
    maxCapPassed: boolean;
    slippagePassed: boolean;
    humanApproved: boolean;
  };
}

interface MarketplaceState {
  ok: boolean;
  parentEns: string;
  parentEnsUrl: string;
  hcsTopicId: string;
  hashScanTopicUrl: string;
  payToAccount: string;
  sellers: SellerRow[];
  decisionLogs: DecisionLog[];
}

interface BuyerStep {
  step: string;
  detail: string;
  timestampIso: string;
  txUrl?: string;
}

interface BuyerRunResult {
  status:
    | "EXECUTED"
    | "NEEDS_HUMAN_APPROVAL"
    | "ABORTED_NO_TRUSTED_SELLER"
    | "REJECTED_BY_GUARDRAIL";
  groqReasoning: string;
  selectedSeller: EnsProfile | null;
  rejectedSellers: Array<{ ensName: string; reason: string }>;
  paidSignal: {
    payload: {
      signal: {
        pair: string;
        direction: string;
        targetMovePct: number;
        rationale: string;
        commitmentHash: string;
        commitTx: { hashScanTxUrl: string };
      };
    };
    settlement: {
      transaction: string;
      hashScanTxUrl: string | null;
    } | null;
  } | null;
  uniswapSwap: { baseScanTxUrl: string; txHash: string } | null;
  saucerSwap: { hashScanTxUrl: string; transactionId: string; expectedSauceFormatted: string } | null;
  decisionAuditTx: { hashScanTxUrl: string; transactionId: string } | null;
  steps: BuyerStep[];
  guardrailReason: string;
}

export default function ReceiptsDashboard() {
  const [market, setMarket] = useState<MarketplaceState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ kind: "info" | "warn" | "success"; text: string; url?: string } | null>(null);

  const [selectedAuditSeller, setSelectedAuditSeller] = useState<SellerRow | null>(null);
  const [simulatingCheater, setSimulatingCheater] = useState(false);
  const [runningRound, setRunningRound] = useState(false);

  // Buyer Agent controls
  const [pair, setPair] = useState<"HBAR/SAUCE" | "ETH/USDC">("HBAR/SAUCE");
  const [venuePreference, setVenuePreference] = useState<
    "AUTO" | "SAUCERSWAP_HEDERA" | "UNISWAP_BASE_SEPOLIA" | "BOTH"
  >("AUTO");
  const [minWinRate, setMinWinRate] = useState(65);
  const [tradeAmount, setTradeAmount] = useState(1);
  const [approvalThreshold, setApprovalThreshold] = useState(2);
  const [runningBuyer, setRunningBuyer] = useState(false);
  const [buyerResult, setBuyerResult] = useState<BuyerRunResult | null>(null);

  const loadMarketplace = useCallback(async () => {
    try {
      setError(null);
      const res = await fetch(`${BACKEND_URL}/api/marketplace`, { cache: "no-store" });
      const data = (await res.json()) as MarketplaceState & { error?: string };
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Backend returned HTTP ${res.status}`);
      }
      setMarket(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach Receipts backend");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMarketplace();
  }, [loadMarketplace]);

  const handleSimulateCheater = async () => {
    setSimulatingCheater(true);
    setToast({
      kind: "info",
      text: "FakeAlpha attempting a backdated commit on Hedera HCS...",
    });
    try {
      const res = await fetch(`${BACKEND_URL}/api/cheater/simulate`, { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Cheater simulation failed");
      }
      setToast({
        kind: "warn",
        text: `Caught FakeAlpha backdating! HCS Mirror Node verified cheat & pruned fakealpha on Sepolia ENS.`,
        url: data.ensSyncTx?.explorerUrl || data.commitTx?.hashScanTxUrl,
      });
      await loadMarketplace();
    } catch (err) {
      setToast({
        kind: "warn",
        text: err instanceof Error ? err.message : "Failed to simulate cheater",
      });
    } finally {
      setSimulatingCheater(false);
    }
  };

  const handleRunLiveRound = async () => {
    setRunningRound(true);
    setToast({
      kind: "info",
      text: "Running live Uniswap + Hedera HCS commit-reveal round (~15s)...",
    });
    try {
      const res = await fetch(`${BACKEND_URL}/api/round/run`, { method: "POST" });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Round execution failed");
      }
      setToast({
        kind: "success",
        text: `Round graded via Uniswap ($${Number(data.startPriceUsd).toFixed(2)} -> $${Number(data.endPriceUsd).toFixed(2)}) & synced to Sepolia ENS!`,
      });
      await loadMarketplace();
    } catch (err) {
      setToast({
        kind: "warn",
        text: err instanceof Error ? err.message : "Live round failed",
      });
    } finally {
      setRunningRound(false);
    }
  };

  const executeBuyerRun = async (humanApproved: boolean) => {
    setRunningBuyer(true);
    try {
      const res = await fetch(`${BACKEND_URL}/api/buyer/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          pair,
          tradeAmount,
          venuePreference,
          minVerifiedWinRate: minWinRate,
          humanApprovalThreshold: approvalThreshold,
          maxTradeCap: 5,
          humanApproved,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Buyer agent failed");
      }
      setBuyerResult(data.result as BuyerRunResult);
      await loadMarketplace();
    } catch (err) {
      setToast({
        kind: "warn",
        text: err instanceof Error ? err.message : "Buyer agent error",
      });
    } finally {
      setRunningBuyer(false);
    }
  };

  const sellers = market?.sellers ?? [];
  const activeCount = sellers.filter((s) => (s.ens?.status ?? s.status) === "ACTIVE").length;
  const prunedCount = sellers.filter((s) => (s.ens?.status ?? s.status) === "PRUNED").length;
  const totalGraded = sellers.reduce((acc, s) => acc + s.totalGraded, 0);
  const bestActive = sellers
    .filter((s) => (s.ens?.status ?? s.status) === "ACTIVE")
    .sort((a, b) => (b.ens?.verifiedWinRate ?? b.verifiedWinRate) - (a.ens?.verifiedWinRate ?? a.verifiedWinRate))[0];

  return (
    <div className="min-h-screen bg-[#060911] text-slate-100">
      {/* Subtle top radial accent */}
      <div className="pointer-events-none fixed inset-x-0 top-0 h-72 bg-gradient-to-b from-emerald-500/8 via-cyan-500/5 to-transparent" />

      <div className="relative mx-auto max-w-7xl px-4 py-6 sm:px-6 lg:px-8">
        {/* Header Bar */}
        <header className="flex flex-col gap-4 border-b border-slate-800/80 pb-5 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/15 ring-1 ring-emerald-400/30">
                <FileCheck2 className="h-5 w-5 text-emerald-400" />
              </div>
              <div>
                <div className="flex items-center gap-2.5">
                  <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
                    RECEIPTS
                  </h1>
                  <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 ring-1 ring-emerald-500/30">
                    ETHGlobal Agentic Markets
                  </span>
                </div>
                <p className="text-xs text-slate-400 sm:text-sm">
                  Cryptographically Pre-Committed Signal Marketplace &amp; Guarded DeFi Agent
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {market && (
              <>
                <a
                  href={market.hashScanTopicUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-purple-500/50 hover:text-purple-200"
                >
                  <span>HCS Topic {market.hcsTopicId}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
                <a
                  href={market.parentEnsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-sky-500/50 hover:text-sky-200"
                >
                  <span>ENSv2 {market.parentEns}</span>
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </>
            )}

            <button
              onClick={handleRunLiveRound}
              disabled={runningRound || loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-500/20 disabled:opacity-50"
            >
              <Activity className={`h-3.5 w-3.5 ${runningRound ? "animate-spin" : ""}`} />
              <span>{runningRound ? "Running Round..." : "Run Graded Round"}</span>
            </button>

            <button
              onClick={handleSimulateCheater}
              disabled={simulatingCheater || loading}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-semibold text-rose-200 transition hover:bg-rose-500/25 disabled:opacity-50"
            >
              <ShieldAlert className={`h-3.5 w-3.5 ${simulatingCheater ? "animate-pulse" : ""}`} />
              <span>{simulatingCheater ? "Catching Cheater..." : "Simulate Cheater"}</span>
            </button>

            <button
              onClick={() => void loadMarketplace()}
              disabled={loading}
              title="Refresh live ENS & Mirror Node state"
              className="inline-flex items-center rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition hover:text-white"
            >
              <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
            </button>
          </div>
        </header>

        {/* Live Toast / Error Banner */}
        {error && (
          <div className="mt-4 flex items-center justify-between rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-sm text-rose-200">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              <span>
                Backend unavailable at <code className="font-mono">{BACKEND_URL}</code>: {error}. Start{" "}
                <code className="font-mono">npm run dev</code> in <code className="font-mono">backend/</code>.
              </span>
            </div>
            <button onClick={() => void loadMarketplace()} className="text-xs underline">
              Retry
            </button>
          </div>
        )}

        {toast && (
          <div
            className={`mt-4 flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
              toast.kind === "warn"
                ? "border-rose-500/40 bg-rose-950/30 text-rose-100"
                : toast.kind === "success"
                  ? "border-emerald-500/40 bg-emerald-950/30 text-emerald-100"
                  : "border-cyan-500/40 bg-cyan-950/30 text-cyan-100"
            }`}
          >
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 shrink-0" />
              <span>{toast.text}</span>
              {toast.url && (
                <a
                  href={toast.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-mono text-xs underline"
                >
                  Verify Tx <ArrowUpRight className="h-3 w-3" />
                </a>
              )}
            </div>
            <button onClick={() => setToast(null)} className="text-slate-400 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {/* Top Live KPIs */}
        <section className="mt-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl border border-slate-800/80 bg-[#0b1120] p-4">
            <p className="text-xs font-medium text-slate-400">Top Verified Seller (ENS)</p>
            <p className="mt-1.5 truncate font-mono text-sm font-semibold text-emerald-300">
              {bestActive ? bestActive.ensName : loading ? "Loading..." : "None Active"}
            </p>
            <p className="mt-1 text-xs text-slate-400">
              {bestActive
                ? `${bestActive.ens?.verifiedWinRate ?? bestActive.verifiedWinRate}% Verified · ${bestActive.ens?.priceHbar ?? 0.05} HBAR`
                : "Needs >= 1 active seller"}
            </p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-[#0b1120] p-4">
            <p className="text-xs font-medium text-slate-400">ENS Fleet Health</p>
            <div className="mt-1.5 flex items-baseline gap-2">
              <span className="text-2xl font-bold text-white">{activeCount}</span>
              <span className="text-xs text-emerald-400">ACTIVE</span>
              <span className="text-slate-600">/</span>
              <span className="text-2xl font-bold text-rose-400">{prunedCount}</span>
              <span className="text-xs text-rose-400">PRUNED</span>
            </div>
            <p className="mt-1 text-xs text-slate-400">Live ENSv2 Sepolia subregistry</p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-[#0b1120] p-4">
            <p className="text-xs font-medium text-slate-400">Mirror Node Graded Calls</p>
            <p className="mt-1.5 text-2xl font-bold text-white">{totalGraded}</p>
            <p className="mt-1 text-xs text-slate-400">SHA-256 commits verified vs Uniswap</p>
          </div>

          <div className="rounded-xl border border-slate-800/80 bg-[#0b1120] p-4">
            <p className="text-xs font-medium text-slate-400">Onchain AI Decisions</p>
            <p className="mt-1.5 text-2xl font-bold text-cyan-300">
              {market?.decisionLogs.length ?? 0}
            </p>
            <p className="mt-1 text-xs text-slate-400">Audit trails published to HCS</p>
          </div>
        </section>

        {/* Main 2-Column Control Room */}
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* LEFT: Verified Signal Leaderboard (7 cols) */}
          <section className="lg:col-span-7 rounded-2xl border border-slate-800/90 bg-[#0b1120] p-5">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-4">
              <div>
                <h2 className="text-base font-semibold text-white">
                  Verified Signal Seller Leaderboard
                </h2>
                <p className="text-xs text-slate-400">
                  Resolved live from Sepolia ENSv2 &amp; graded against Uniswap prices + Hedera Mirror Node
                </p>
              </div>
              <span className="rounded-md bg-slate-800/80 px-2.5 py-1 font-mono text-[11px] text-slate-300">
                No Hardcoded Scores
              </span>
            </div>

            <div className="mt-4 space-y-3">
              {loading && sellers.length === 0 ? (
                <div className="py-12 text-center text-sm text-slate-400">
                  Resolving ENSv2 Sepolia records &amp; Hedera Mirror Node history...
                </div>
              ) : (
                sellers.map((seller) => {
                  const ensStatus = seller.ens?.status ?? seller.status;
                  const verifiedPct = seller.ens?.verifiedWinRate ?? seller.verifiedWinRate;
                  const claimedPct = seller.ens?.claimedWinRate ?? seller.claimedWinRate;
                  const isPruned = ensStatus === "PRUNED";
                  const gap = claimedPct - verifiedPct;

                  return (
                    <div
                      key={seller.sellerId}
                      className={`rounded-xl border p-4 transition ${
                        isPruned
                          ? "border-rose-500/35 bg-rose-950/15"
                          : "border-slate-800 bg-slate-900/50 hover:border-slate-700"
                      }`}
                    >
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-semibold text-white">
                              {seller.ensName}
                            </span>
                            {isPruned ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-rose-500/20 px-2 py-0.5 text-[11px] font-semibold text-rose-300 ring-1 ring-rose-500/40">
                                <XCircle className="h-3 w-3" /> PRUNED
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30">
                                <ShieldCheck className="h-3 w-3" /> ACTIVE
                              </span>
                            )}
                          </div>

                          <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
                            <span>
                              x402 Price:{" "}
                              <strong className="text-slate-200">
                                {seller.ens?.priceHbar ?? 0.05} HBAR
                              </strong>
                            </span>
                            <span>
                              Pref:{" "}
                              <code className="font-mono text-[11px] text-purple-300">
                                {seller.ens?.paymentPreference ?? "hedera:testnet:HBAR"}
                              </code>
                            </span>
                            {seller.cheatCount > 0 && (
                              <span className="font-medium text-rose-400">
                                {seller.cheatCount} Cheat{seller.cheatCount > 1 ? "s" : ""} Caught
                              </span>
                            )}
                            {seller.hiddenLosses > 0 && (
                              <span className="text-amber-400">
                                {seller.hiddenLosses} Hidden Loss{seller.hiddenLosses > 1 ? "es" : ""}
                              </span>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-4">
                          <div className="text-right">
                            <div className="text-[11px] text-slate-400">Claimed vs Verified</div>
                            <div className="mt-0.5 flex items-baseline justify-end gap-2">
                              <span className="font-mono text-xs text-slate-400 line-through">
                                {claimedPct}%
                              </span>
                              <span
                                className={`font-mono text-xl font-bold ${
                                  isPruned ? "text-rose-400" : "text-emerald-400"
                                }`}
                              >
                                {verifiedPct}%
                              </span>
                            </div>
                            {gap >= 25 && (
                              <span className="text-[10px] font-semibold text-rose-400">
                                -{gap}% inflated claim
                              </span>
                            )}
                          </div>

                          <button
                            onClick={() => setSelectedAuditSeller(seller)}
                            className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-cyan-500/50 hover:text-cyan-200"
                          >
                            Audit ({seller.history.length})
                          </button>
                        </div>
                      </div>

                      {/* Win-Rate Progress Bar + Explorer Links */}
                      <div className="mt-3 flex items-center gap-3">
                        <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                          <div
                            className={`h-full rounded-full transition-all ${
                              isPruned ? "bg-rose-500" : "bg-emerald-500"
                            }`}
                            style={{ width: `${Math.max(4, verifiedPct)}%` }}
                          />
                        </div>
                        <div className="flex items-center gap-2.5 text-[11px]">
                          {seller.ens?.ensAppUrl && (
                            <a
                              href={seller.ens.ensAppUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                            >
                              ENS <ExternalLink className="h-3 w-3" />
                            </a>
                          )}
                          <a
                            href={seller.hashScanTopicUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-purple-400 hover:underline"
                          >
                            HCS <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </section>

          {/* RIGHT: Autonomous Buyer Agent Console (5 cols) */}
          <section className="lg:col-span-5 rounded-2xl border border-slate-800/90 bg-[#0b1120] p-5 flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-800/80 pb-4">
              <div className="flex items-center gap-2">
                <Bot className="h-5 w-5 text-cyan-400" />
                <div>
                  <h2 className="text-base font-semibold text-white">
                    Autonomous Buyer Agent
                  </h2>
                  <p className="text-xs text-slate-400">
                    Groq Llama 3.3 70B · Deterministic Guardrails · x402 · DEX Swap
                  </p>
                </div>
              </div>
            </div>

            {/* Agent Parameters */}
            <div className="mt-4 space-y-3.5">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-400">Market Pair</label>
                  <select
                    value={pair}
                    onChange={(e) => setPair(e.target.value as "HBAR/SAUCE" | "ETH/USDC")}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="HBAR/SAUCE">HBAR / SAUCE (Hedera)</option>
                    <option value="ETH/USDC">ETH / USDC (Base Sepolia)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-400">DEX Routing</label>
                  <select
                    value={venuePreference}
                    onChange={(e) =>
                      setVenuePreference(
                        e.target.value as
                          | "AUTO"
                          | "SAUCERSWAP_HEDERA"
                          | "UNISWAP_BASE_SEPOLIA"
                          | "BOTH"
                      )
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-xs text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="AUTO">Auto-Route by Asset</option>
                    <option value="SAUCERSWAP_HEDERA">SaucerSwap (Hedera)</option>
                    <option value="UNISWAP_BASE_SEPOLIA">Uniswap (Base Sepolia)</option>
                    <option value="BOTH">Both DEXs (Cross-Chain)</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="flex justify-between text-xs">
                  <span className="text-slate-400">Min Verified Win Rate Guardrail</span>
                  <span className="font-mono font-semibold text-emerald-400">{minWinRate}%</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={90}
                  step={5}
                  value={minWinRate}
                  onChange={(e) => setMinWinRate(Number(e.target.value))}
                  className="mt-1.5 w-full accent-emerald-500"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-400">
                    Trade Amount ({pair === "ETH/USDC" ? "USDC" : "HBAR"})
                  </label>
                  <input
                    type="number"
                    min={0.5}
                    max={5}
                    step={0.5}
                    value={tradeAmount}
                    onChange={(e) => setTradeAmount(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs text-slate-400">
                    Human Approval Above
                  </label>
                  <input
                    type="number"
                    min={0.5}
                    max={5}
                    step={0.5}
                    value={approvalThreshold}
                    onChange={(e) => setApprovalThreshold(Number(e.target.value))}
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 font-mono text-xs text-white focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              </div>

              <button
                onClick={() => void executeBuyerRun(false)}
                disabled={runningBuyer || loading}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 shadow-lg shadow-emerald-500/10 transition hover:brightness-110 disabled:opacity-50"
              >
                <Play className="h-4 w-4 fill-current" />
                <span>
                  {runningBuyer
                    ? "Agent Evaluating ENS -> Paying x402 -> Trading..."
                    : "Run Buyer Agent (Groq + x402)"}
                </span>
              </button>
            </div>

            {/* Human Approval Guardrail Modal/Banner */}
            {buyerResult?.status === "NEEDS_HUMAN_APPROVAL" && (
              <div className="mt-4 rounded-xl border border-amber-500/50 bg-amber-950/30 p-4">
                <div className="flex items-start gap-2.5">
                  <Wallet className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
                  <div>
                    <h3 className="text-sm font-semibold text-amber-200">
                      Human Approval Guardrail Triggered
                    </h3>
                    <p className="mt-1 text-xs text-amber-100/80">{buyerResult.guardrailReason}</p>
                    {buyerResult.paidSignal && (
                      <p className="mt-1.5 font-mono text-xs text-emerald-300">
                        Signal unlocked: {buyerResult.paidSignal.payload.signal.pair} →{" "}
                        {buyerResult.paidSignal.payload.signal.direction}
                      </p>
                    )}
                    <div className="mt-3 flex gap-2">
                      <button
                        onClick={() => void executeBuyerRun(true)}
                        disabled={runningBuyer}
                        className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-300"
                      >
                        Approve &amp; Execute Swap
                      </button>
                      <button
                        onClick={() => setBuyerResult(null)}
                        className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
                      >
                        Reject
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* Live Execution Result & Steps */}
            {buyerResult && (
              <div className="mt-4 space-y-3 border-t border-slate-800/80 pt-4">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Execution Trace
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                      buyerResult.status === "EXECUTED"
                        ? "bg-emerald-500/15 text-emerald-300"
                        : buyerResult.status === "NEEDS_HUMAN_APPROVAL"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {buyerResult.status}
                  </span>
                </div>

                <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-xs text-slate-300">
                  <span className="font-semibold text-cyan-300">Groq Reasoning: </span>
                  {buyerResult.groqReasoning}
                </div>

                <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
                  {buyerResult.steps.map((s, idx) => (
                    <div
                      key={`${s.step}-${idx}`}
                      className="flex items-start gap-2 rounded-lg border border-slate-800/70 bg-slate-950/60 px-3 py-2 text-xs"
                    >
                      <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-[11px] font-semibold text-slate-200">
                          {s.step}
                        </div>
                        <div className="text-slate-400 break-words">{s.detail}</div>
                        {s.txUrl && (
                          <a
                            href={s.txUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] text-cyan-400 hover:underline"
                          >
                            View Onchain Proof <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        </div>

        {/* Bottom: Onchain Decision Audit Log from Hedera Mirror Node */}
        <section className="mt-6 rounded-2xl border border-slate-800/90 bg-[#0b1120] p-5">
          <div className="flex items-center justify-between border-b border-slate-800/80 pb-3">
            <div>
              <h2 className="text-base font-semibold text-white">
                Immutable AI Decision Audit Trail (Hedera Mirror Node)
              </h2>
              <p className="text-xs text-slate-400">
                Every seller rejection, guardrail check, x402 payment, and DEX swap logged to HCS
              </p>
            </div>
          </div>

          <div className="mt-3 space-y-2.5">
            {market && market.decisionLogs.length > 0 ? (
              market.decisionLogs.slice(0, 6).map((log) => (
                <div
                  key={`${log.sequenceNumber}-${log.consensusIso}`}
                  className="flex flex-col gap-2 rounded-xl border border-slate-800/80 bg-slate-900/50 p-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[11px] text-purple-300">
                        HCS #{log.sequenceNumber}
                      </span>
                      <span className="text-slate-500">·</span>
                      <span className="font-mono text-slate-300">
                        Selected: {log.selectedSeller ?? "NONE (Aborted)"}
                      </span>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                        {log.routedVenue}
                      </span>
                    </div>
                    <p className="text-slate-400">{log.summary}</p>
                  </div>

                  <div className="flex shrink-0 items-center gap-3">
                    {log.x402TxHash && (
                      <a
                        href={`https://hashscan.io/testnet/transaction/${encodeURIComponent(log.x402TxHash)}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-emerald-400 hover:underline"
                      >
                        x402 Tx <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                    {log.swapTxHash && (
                      <a
                        href={
                          log.swapTxHash.startsWith("0x")
                            ? `https://sepolia.basescan.org/tx/${log.swapTxHash}`
                            : `https://hashscan.io/testnet/transaction/${encodeURIComponent(log.swapTxHash)}`
                        }
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-mono text-[11px] text-cyan-400 hover:underline"
                      >
                        Swap Tx <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))
            ) : (
              <div className="py-6 text-center text-xs text-slate-500">
                No AI decision trails logged yet — click &ldquo;Run Buyer Agent&rdquo; above to create one!
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Audit Receipt Drawer */}
      {selectedAuditSeller && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/70 backdrop-blur-sm">
          <div className="h-full w-full max-w-xl overflow-y-auto border-l border-slate-800 bg-[#0b1120] p-6">
            <div className="flex items-start justify-between border-b border-slate-800 pb-4">
              <div>
                <h3 className="font-mono text-lg font-bold text-white">
                  {selectedAuditSeller.ensName}
                </h3>
                <p className="text-xs text-slate-400">
                  Cryptographic HCS Commit-Reveal Audit History ({selectedAuditSeller.history.length} rounds)
                </p>
              </div>
              <button
                onClick={() => setSelectedAuditSeller(null)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {selectedAuditSeller.ens && (
              <div className="mt-4 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs space-y-1">
                <div className="font-semibold text-sky-300">Live ENSv2 Sepolia Records</div>
                <div className="font-mono text-[11px] text-slate-300 break-all">
                  Endpoint: {selectedAuditSeller.ens.endpoint}
                </div>
                <div className="font-mono text-[11px] text-slate-400">
                  Payment Pref: {selectedAuditSeller.ens.paymentPreference} | Status:{" "}
                  {selectedAuditSeller.ens.status}
                </div>
              </div>
            )}

            <div className="mt-4 space-y-3">
              {selectedAuditSeller.history.map((item) => {
                const isCheat =
                  item.verdict === "CHEATER_BACKDATED" ||
                  item.verdict === "CHEATER_TAMPERED" ||
                  item.verdict === "AUTO_LOSS_NO_REVEAL";
                const isWin = item.verdict === "WIN";
                return (
                  <div
                    key={`${item.windowId}-${item.commitSequenceNumber}`}
                    className={`rounded-xl border p-3.5 text-xs ${
                      isCheat
                        ? "border-rose-500/40 bg-rose-950/20"
                        : isWin
                          ? "border-emerald-500/30 bg-emerald-950/10"
                          : "border-slate-800 bg-slate-900/40"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[11px] text-slate-300">{item.windowId}</span>
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          isCheat
                            ? "bg-rose-500/20 text-rose-300"
                            : isWin
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {item.verdict}
                      </span>
                    </div>
                    <p className="mt-1.5 text-slate-300">{item.reason}</p>
                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-slate-400">
                      <span>HCS Commit #{item.commitSequenceNumber}</span>
                      <span>{item.commitConsensusIso}</span>
                      {item.startPriceUsd !== null && item.endPriceUsd !== null && (
                        <span>
                          Uniswap: ${item.startPriceUsd.toFixed(2)} → ${item.endPriceUsd.toFixed(2)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
