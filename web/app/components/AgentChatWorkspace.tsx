"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  User,
  Wallet,
  Zap,
} from "lucide-react";
import SwapExecutionReceipt from "./SwapExecutionReceipt";
import WalletBalanceStrip from "./WalletBalanceStrip";
import type {
  AgentTaskOperation,
  AgentTaskRecord,
  ChatPolicyContext,
  ChatTurn,
  MarketPair,
  SuggestedOperationChip,
  VenuePreference,
  WalletBalancesSnapshot,
} from "./types";

interface AgentChatWorkspaceProps {
  turns: ChatTurn[];
  isRunning: boolean;
  policy: ChatPolicyContext;
  wallets?: WalletBalancesSnapshot;
  loadingWallets?: boolean;
  onChangePolicy: (next: ChatPolicyContext) => void;
  onDispatchCommand: (params: {
    message: string;
    actionHint?: AgentTaskOperation;
    contextOverrides?: Partial<ChatPolicyContext & { humanApproved?: boolean }>;
  }) => void;
  onApproveTask: (task: AgentTaskRecord) => void;
  onRejectApproval: (turnId: string) => void;
}

const PRIMARY_ACTIONS: SuggestedOperationChip[] = [
  {
    id: "audit-ens",
    label: "Audit seller marketplace",
    subtitle: "Verify ENSv2 & HCS evidence",
    prompt: "Audit live ENSv2 seller profiles on Sepolia and grade Hedera Mirror Node records.",
    actionHint: "AUDIT_MARKETPLACE",
    accent: "sky",
  },
  {
    id: "swap-base-sepolia",
    label: "Buy signal & execute swap",
    subtitle: "x402 HBAR + Base Sepolia Uniswap",
    prompt:
      "Find the highest verified seller on ENSv2, pay 0.05 HBAR via x402 for an ETH/USDC signal, and buy the growing currency using our Base Sepolia balance on Uniswap.",
    actionHint: "BUYER_TRADE",
    accent: "emerald",
    contextOverrides: {
      pair: "ETH/USDC",
      tradeAmount: 1,
      venuePreference: "UNISWAP_BASE_SEPOLIA",
      humanApproved: false,
    },
  },
  {
    id: "human-approval",
    label: "Test agent safety",
    subtitle: "Human approval guardrail (>2)",
    prompt: "Attempt a 3 HBAR trade to demonstrate the deterministic Human Approval guardrail.",
    actionHint: "BUYER_TRADE",
    accent: "amber",
    contextOverrides: {
      pair: "HBAR/SAUCE",
      tradeAmount: 3,
      humanApprovalThreshold: 2,
      venuePreference: "SAUCERSWAP_HEDERA",
      humanApproved: false,
    },
  },
];

const MORE_ACTIONS: SuggestedOperationChip[] = [
  {
    id: "catch-cheater",
    label: "Catch FakeAlpha cheater",
    subtitle: "HCS backdate trap + Prune ENS",
    prompt: "Simulate FakeAlpha posting a backdated commit on HCS and prune it on Sepolia ENSv2.",
    actionHint: "SIMULATE_CHEATER",
    accent: "rose",
  },
  {
    id: "live-round",
    label: "Run live graded round",
    subtitle: "Selected pair · live quotes",
    prompt: "Grade a new round for the selected pair using live gateway quotes.",
    actionHint: "RUN_GRADED_ROUND",
    accent: "purple",
  },
  {
    id: "swap-sauce",
    label: "Hedera: Signal -> SaucerSwap",
    subtitle: "x402 HBAR + HBAR/SAUCE Swap",
    prompt:
      "Evaluate ENSv2 sellers, pay 0.05 HBAR via x402 for HBAR/SAUCE, and trade the stronger currency using our Hedera balance on SaucerSwap Testnet.",
    actionHint: "BUYER_TRADE",
    accent: "emerald",
    contextOverrides: {
      pair: "HBAR/SAUCE",
      tradeAmount: 1,
      venuePreference: "SAUCERSWAP_HEDERA",
      humanApproved: false,
    },
  },
];

export const SUGGESTED_OPERATIONS: SuggestedOperationChip[] = [
  ...PRIMARY_ACTIONS,
  ...MORE_ACTIONS,
];

function formatPlainStepLabel(step: string): string {
  switch (step) {
    case "INTENT_ROUTING":
      return "Understood instruction";
    case "ENS_DISCOVERY":
      return "Discovered sellers on ENSv2";
    case "GROQ_EVALUATION":
    case "GROQ_REASONED":
      return "Agent evaluated seller reputation";
    case "SELLER_SELECTED":
      return "Selected verified seller";
    case "X402_PAYMENT":
    case "SIGNAL_UNLOCKED":
      return "Signal payment settled (x402)";
    case "WALLET_BALANCES":
      return "Inspected live wallet balances";
    case "GUARDRAILS_PASSED":
      return "Trade passed your safety policy";
    case "NEEDS_HUMAN_APPROVAL":
      return "Paused for explicit approval";
    case "UNISWAP_EXEC":
    case "UNISWAP_CONFIRMED":
      return "Swap confirmed on Base Sepolia";
    case "SAUCERSWAP_EXEC":
    case "SAUCERSWAP_CONFIRMED":
      return "Swap confirmed on SaucerSwap";
    case "HCS_AUDIT":
      return "Execution evidence recorded on Hedera";
    case "HCS_CAUGHT_BACKDATE":
      return "Detected backdated commitment";
    case "ENS_PRUNED":
      return "Pruned cheater on Sepolia ENSv2";
    default:
      return step.replace(/_/g, " ");
  }
}

const CHIP_STYLES: Record<SuggestedOperationChip["accent"], string> = {
  sky: "border-sky-500/35 bg-sky-500/10 hover:border-sky-400/70 hover:bg-sky-500/20 text-sky-200",
  rose: "border-rose-500/35 bg-rose-500/10 hover:border-rose-400/70 hover:bg-rose-500/20 text-rose-200",
  purple:
    "border-purple-500/35 bg-purple-500/10 hover:border-purple-400/70 hover:bg-purple-500/20 text-purple-200",
  emerald:
    "border-emerald-500/35 bg-emerald-500/10 hover:border-emerald-400/70 hover:bg-emerald-500/20 text-emerald-200",
  amber:
    "border-amber-500/35 bg-amber-500/10 hover:border-amber-400/70 hover:bg-amber-500/20 text-amber-200",
  pink: "border-pink-500/35 bg-pink-500/10 hover:border-pink-400/70 hover:bg-pink-500/20 text-pink-200",
};

export default function AgentChatWorkspace({
  turns,
  isRunning,
  policy,
  wallets,
  loadingWallets,
  onChangePolicy,
  onDispatchCommand,
  onApproveTask,
  onRejectApproval,
}: AgentChatWorkspaceProps) {
  const [draft, setDraft] = useState("");
  const [showPolicyBar, setShowPolicyBar] = useState(false);
  const [showAdvancedPolicy, setShowAdvancedPolicy] = useState(false);
  const [showMoreActions, setShowMoreActions] = useState(false);
  const [expandedStepsByTurn, setExpandedStepsByTurn] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const unitLabel = policy.pair === "ETH/USDC" ? "USDC" : "HBAR";

  useEffect(() => {
    const el = scrollRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [turns]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || isRunning) return;
    setDraft("");
    onDispatchCommand({ message: text });
  };

  return (
    <section className="order-1 lg:order-2 lg:col-span-8 flex flex-col rounded-2xl border border-slate-800/80 bg-[#0b101b]/90 backdrop-blur-md overflow-hidden">
      {/* Chat Workspace Header & Live Wallet Balances */}
      <div className="space-y-3 border-b border-slate-800/80 px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-sky-500/40 bg-sky-500/15 text-sky-300">
              <Bot className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Receipts Buyer Agent
              </h2>
              <p className="text-[11px] text-slate-400">
                Ready to verify signals, check policy, and execute guarded swaps
              </p>
            </div>
          </div>

          <button
            onClick={() => setShowPolicyBar((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition ${
              showPolicyBar
                ? "border-sky-500/60 bg-sky-500/15 text-sky-200"
                : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-600"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>
              Policy: {policy.tradeAmount} {unitLabel} · Approve &gt;{policy.humanApprovalThreshold} · Min {policy.minVerifiedWinRate}%
            </span>
          </button>
        </div>

        <WalletBalanceStrip wallets={wallets} loading={loadingWallets} />

        <AnimatePresence initial={false}>
          {showPolicyBar && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <div className="space-y-2.5 rounded-xl border border-slate-800 bg-[#060912]/80 p-3 text-xs">
                <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                  <div>
                    <label className="block font-mono text-[10px] text-slate-400">
                      Preferred Network / Venue
                    </label>
                    <select
                      value={policy.venuePreference}
                      onChange={(e) =>
                        onChangePolicy({
                          ...policy,
                          venuePreference: e.target.value as VenuePreference,
                          pair: e.target.value === "AUTO" ? policy.pair : e.target.value === "UNISWAP_BASE_SEPOLIA" ? "ETH/USDC" : "HBAR/SAUCE",
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white focus:border-sky-500 focus:outline-none"
                    >
                      <option value="AUTO">Auto-Route</option>
                      <option value="UNISWAP_BASE_SEPOLIA">Base Sepolia (Uniswap V3)</option>
                      <option value="SAUCERSWAP_HEDERA">Hedera Testnet (SaucerSwap)</option>
                    </select>
                  </div>

                  <div>
                    <label className="block font-mono text-[10px] text-slate-400">
                      Trade Amount ({unitLabel})
                    </label>
                    <input
                      type="number"
                      min={0.5}
                      max={5}
                      step={0.5}
                      value={policy.tradeAmount}
                      onChange={(e) =>
                        onChangePolicy({ ...policy, tradeAmount: Number(e.target.value) })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-white"
                    />
                  </div>

                  <div>
                    <label className="block font-mono text-[10px] text-slate-400">
                      Approval Threshold ({unitLabel})
                    </label>
                    <input
                      type="number"
                      min={0.5}
                      max={5}
                      step={0.5}
                      value={policy.humanApprovalThreshold}
                      onChange={(e) =>
                        onChangePolicy({
                          ...policy,
                          humanApprovalThreshold: Number(e.target.value),
                        })
                      }
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-white"
                    />
                  </div>
                </div>

                <div>
                  <button
                    type="button"
                    onClick={() => setShowAdvancedPolicy((v) => !v)}
                    className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-slate-200"
                  >
                    <span>{showAdvancedPolicy ? "Hide" : "Show"} advanced policy</span>
                    <ChevronDown
                      className={`h-3 w-3 transition-transform ${showAdvancedPolicy ? "rotate-180" : ""}`}
                    />
                  </button>

                  {showAdvancedPolicy && (
                    <div className="mt-2 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                      <div>
                        <label className="block font-mono text-[10px] text-slate-400">Pair</label>
                        <select
                          value={policy.pair}
                          onChange={(e) =>
                            onChangePolicy({ ...policy, pair: e.target.value as MarketPair, venuePreference: "AUTO" })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white"
                        >
                          <option value="ETH/USDC">ETH / USDC (UP = buy WETH)</option>
                          <option value="HBAR/SAUCE">HBAR / SAUCE (UP = buy HBAR)</option>
                        </select>
                      </div>

                      <div>
                        <label className="block font-mono text-[10px] text-slate-400">
                          Min Verified Accuracy (%)
                        </label>
                        <input
                          type="number"
                          min={40}
                          max={95}
                          step={5}
                          value={policy.minVerifiedWinRate}
                          onChange={(e) =>
                            onChangePolicy({
                              ...policy,
                              minVerifiedWinRate: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-white"
                        />
                      </div>

                      <div>
                        <label className="block font-mono text-[10px] text-slate-400">
                          Max Trade Cap ({unitLabel})
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={10}
                          step={1}
                          value={policy.maxTradeCap}
                          onChange={(e) =>
                            onChangePolicy({
                              ...policy,
                              maxTradeCap: Number(e.target.value),
                            })
                          }
                          className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 font-mono text-xs text-white"
                        />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Live Conversational Execution Feed */}
      <div
        ref={scrollRef}
        className="flex-1 space-y-4 overflow-y-auto px-5 py-4 min-h-[340px] max-h-[460px]"
      >
        {turns.map((turn) => {
          const isUser = turn.role === "user";
          const t = turn.task;

          if (isUser) {
            return (
              <motion.div
                key={turn.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                className="flex justify-end"
              >
                <div className="flex max-w-[85%] items-start gap-2.5">
                  <div className="rounded-2xl rounded-tr-sm border border-cyan-500/35 bg-cyan-950/35 px-4 py-2.5 text-xs text-cyan-50 shadow-sm">
                    {turn.content}
                  </div>
                  <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-slate-700 bg-slate-800 text-slate-300">
                    <User className="h-3.5 w-3.5" />
                  </div>
                </div>
              </motion.div>
            );
          }

          return (
            <motion.div
              key={turn.id}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              className="flex items-start gap-2.5"
            >
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-emerald-500/40 bg-emerald-500/15 text-emerald-300">
                <Bot className="h-3.5 w-3.5" />
              </div>

              <div className="min-w-0 flex-1 space-y-2.5 rounded-2xl rounded-tl-sm border border-slate-800/90 bg-[#070b14]/90 p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[11px] font-semibold text-cyan-300">
                      Receipts Agent
                    </span>
                    {t && (
                      <span
                        className={`rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          t.status === "EXECUTED" || t.status === "COMPLETED"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : t.status === "NEEDS_HUMAN_APPROVAL"
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-rose-500/20 text-rose-300"
                        }`}
                      >
                        {t.status}
                      </span>
                    )}
                    {turn.isStreaming && (
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-cyan-400">
                        <span className="h-1.5 w-1.5 animate-ping rounded-full bg-cyan-400" />
                        Live onchain stream
                      </span>
                    )}
                  </div>
                  {t?.durationMs && (
                    <span className="font-mono text-[10px] text-slate-500">
                      {(t.durationMs / 1000).toFixed(1)}s
                    </span>
                  )}
                </div>

                <p className="whitespace-pre-line leading-relaxed text-slate-200">
                  {turn.error ? `Error: ${turn.error}` : turn.content}
                </p>

                {t?.groqReasoning && (
                  <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-3 text-[11px] text-slate-300">
                    <span className="font-semibold text-cyan-300">Groq Decision Logic: </span>
                    {t.groqReasoning}
                  </div>
                )}

                {/* Inline Financial Decision Card for Human Approval */}
                {t?.status === "NEEDS_HUMAN_APPROVAL" && t.humanApprovalParams && (
                  <div className="rounded-xl border border-amber-500/50 bg-amber-950/25 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <div className="flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-amber-200">
                            Approval Required — Review This Trade
                          </span>
                          {t.decisionId && (
                            <span className="font-mono text-[10px] text-amber-300/80">
                              {t.decisionId}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] text-amber-100/80">
                          Your agent wants to execute a trade that exceeds your automatic{" "}
                          {t.humanApprovalParams.humanApprovalThreshold} threshold.
                        </p>
                        <div className="mt-2 grid grid-cols-2 gap-2 rounded-lg border border-amber-500/30 bg-[#0b101b]/70 p-2 font-mono text-[11px] text-slate-200 sm:grid-cols-3">
                          <div>
                            <span className="block text-[9px] uppercase text-slate-400">Pair</span>
                            {t.humanApprovalParams.pair}
                          </div>
                          <div>
                            <span className="block text-[9px] uppercase text-slate-400">
                              Proposed Size
                            </span>
                            {t.humanApprovalParams.tradeAmount}
                          </div>
                          <div>
                            <span className="block text-[9px] uppercase text-slate-400">
                              Max Slippage
                            </span>
                            1.0%
                          </div>
                        </div>
                        <p className="mt-1.5 text-[10px] text-amber-200/70">
                          Approval authorizes this specific transaction only and never grants unlimited permissions.
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            disabled={isRunning}
                            onClick={() => onApproveTask(t)}
                            className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                          >
                            Approve this trade
                          </button>
                          <button
                            disabled={isRunning}
                            onClick={() => onRejectApproval(turn.id)}
                            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-50"
                          >
                            Reject trade
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Policy Decision & Execution Receipt Card */}
                {t && <SwapExecutionReceipt task={t} />}

                {/* Plain-English Steps with Expandable Technical Log */}
                {turn.steps && turn.steps.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-800/70 pt-2.5">
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-[10px] uppercase text-slate-500">
                        Agent Steps ({turn.steps.length})
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedStepsByTurn((prev) => ({
                            ...prev,
                            [turn.id]: !prev[turn.id],
                          }))
                        }
                        className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-slate-200"
                      >
                        <span>{expandedStepsByTurn[turn.id] ? "Plain view" : "Technical log"}</span>
                        <ChevronDown
                          className={`h-3 w-3 transition-transform ${
                            expandedStepsByTurn[turn.id] ? "rotate-180" : ""
                          }`}
                        />
                      </button>
                    </div>
                    {turn.steps.map((s, idx) => {
                      const isBad =
                        s.step.includes("ABORT") ||
                        s.step.includes("REJECT") ||
                        s.step.includes("CAUGHT") ||
                        s.step === "FAILED";
                      const showTech = Boolean(expandedStepsByTurn[turn.id]);
                      return (
                        <div
                          key={`${s.step}-${idx}`}
                          className="flex items-start gap-2 rounded-lg border border-slate-800/70 bg-slate-950/60 px-2.5 py-1.5 text-[11px]"
                        >
                          {isBad ? (
                            <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                          ) : (
                            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          )}
                          <div className="min-w-0 flex-1">
                            <span className="font-semibold text-slate-200">
                              {showTech ? s.step : formatPlainStepLabel(s.step)}
                            </span>{" "}
                            <span className="text-slate-400 break-words">{s.detail}</span>
                            {s.txUrl && (
                              <a
                                href={s.txUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="ml-2 inline-flex items-center gap-0.5 font-mono text-sky-400 hover:underline"
                              >
                                Proof <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Explorer Proof Links */}
                {t &&
                  (t.x402TxUrl ||
                    t.saucerSwapTxUrl ||
                    t.uniswapTxUrl ||
                    t.decisionAuditTxUrl ||
                    t.ensExplorerUrl) && (
                    <div className="flex flex-wrap gap-2 pt-1 font-mono text-[11px]">
                      {t.ensExplorerUrl && (
                        <a
                          href={t.ensExplorerUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-sky-500/35 bg-sky-500/10 px-2 py-0.5 text-sky-300 hover:underline"
                        >
                          Sepolia ENS <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                      {t.x402TxUrl && (
                        <a
                          href={t.x402TxUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-purple-300 hover:underline"
                        >
                          x402 HBAR Settlement <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                      {t.saucerSwapTxUrl && (
                        <a
                          href={t.saucerSwapTxUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 hover:underline"
                        >
                          SaucerSwap Swap <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                      {t.uniswapTxUrl && (
                        <a
                          href={t.uniswapTxUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-pink-500/35 bg-pink-500/10 px-2 py-0.5 text-pink-300 hover:underline"
                        >
                          Uniswap Swap <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                      {t.decisionAuditTxUrl && (
                        <a
                          href={t.decisionAuditTxUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-purple-500/35 bg-purple-500/10 px-2 py-0.5 text-purple-300 hover:underline"
                        >
                          HCS Audit <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  )}
              </div>
            </motion.div>
          );
        })}
      </div>

      {/* Focused Suggested Actions + More Examples + Composer */}
      <div className="border-t border-slate-800/80 bg-[#060912]/85 p-4 space-y-3">
        <div>
          <div className="mb-2 flex items-center justify-between">
            <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-slate-400">
              <Sparkles className="h-3 w-3 text-sky-400" />
              <span>Try Receipts</span>
            </div>
            <button
              type="button"
              onClick={() => setShowMoreActions((v) => !v)}
              className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-400 hover:text-slate-200"
            >
              <span>{showMoreActions ? "Fewer actions" : "More examples"}</span>
              <ChevronDown
                className={`h-3 w-3 transition-transform ${showMoreActions ? "rotate-180" : ""}`}
              />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-3">
            {(showMoreActions ? [...PRIMARY_ACTIONS, ...MORE_ACTIONS] : PRIMARY_ACTIONS).map(
              (chip) => (
                <button
                  key={chip.id}
                  disabled={isRunning}
                  onClick={() =>
                    onDispatchCommand({
                      message: chip.prompt,
                      actionHint: chip.actionHint,
                      ...(chip.contextOverrides ? { contextOverrides: chip.contextOverrides } : {}),
                    })
                  }
                  className={`group flex items-start gap-2 rounded-xl border px-2.5 py-2 text-left transition disabled:opacity-50 ${CHIP_STYLES[chip.accent]}`}
                >
                  <Zap className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-80 group-hover:scale-110 transition-transform" />
                  <div className="min-w-0">
                    <div className="truncate text-[11px] font-semibold">{chip.label}</div>
                    <div className="truncate text-[10px] opacity-75">{chip.subtitle}</div>
                  </div>
                </button>
              )
            )}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="relative flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              value={draft}
              disabled={isRunning}
              onChange={(e) => setDraft(e.target.value)}
              placeholder='Tell Receipts what to do (e.g. "Find a verified ETH/USDC signal and grow my Base Sepolia balance")...'
              className="w-full rounded-xl border border-slate-700/90 bg-slate-900/90 py-2.5 pl-3.5 pr-4 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none disabled:opacity-60"
            />
          </div>
          <button
            type="submit"
            disabled={isRunning || !draft.trim()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 px-4 py-2.5 text-xs font-semibold text-slate-950 shadow-lg shadow-emerald-500/15 transition hover:brightness-110 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" />
            <span>{isRunning ? "Running..." : "Send"}</span>
          </button>
        </form>
      </div>
    </section>
  );
}
