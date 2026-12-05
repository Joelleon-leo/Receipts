"use client";

import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Bot,
  CheckCircle2,
  ExternalLink,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  User,
  Wallet,
  Zap,
} from "lucide-react";
import type {
  AgentTaskOperation,
  AgentTaskRecord,
  ChatPolicyContext,
  ChatTurn,
  MarketPair,
  SuggestedOperationChip,
  VenuePreference,
} from "./types";

interface AgentChatWorkspaceProps {
  turns: ChatTurn[];
  isRunning: boolean;
  policy: ChatPolicyContext;
  onChangePolicy: (next: ChatPolicyContext) => void;
  onDispatchCommand: (params: {
    message: string;
    actionHint?: AgentTaskOperation;
    contextOverrides?: Partial<ChatPolicyContext & { humanApproved?: boolean }>;
  }) => void;
  onApproveTask: (task: AgentTaskRecord) => void;
  onRejectApproval: (turnId: string) => void;
}

export const SUGGESTED_OPERATIONS: SuggestedOperationChip[] = [
  {
    id: "audit-ens",
    label: "Audit ENSv2 Marketplace",
    subtitle: "Resolve Sepolia & Mirror Node",
    prompt: "Audit live ENSv2 seller profiles on Sepolia and grade Hedera Mirror Node records.",
    actionHint: "AUDIT_MARKETPLACE",
    accent: "sky",
  },
  {
    id: "catch-cheater",
    label: "Catch FakeAlpha Cheater",
    subtitle: "HCS backdate trap + Prune ENS",
    prompt: "Simulate FakeAlpha posting a backdated commit on HCS and prune it on Sepolia ENSv2.",
    actionHint: "SIMULATE_CHEATER",
    accent: "rose",
  },
  {
    id: "live-round",
    label: "Run Live Graded Round",
    subtitle: "Uniswap quote -> HCS -> ENS",
    prompt: "Run a fresh live commit-reveal round against real Uniswap ETH/USDC quotes.",
    actionHint: "RUN_GRADED_ROUND",
    accent: "purple",
  },
  {
    id: "swap-base-sepolia",
    label: "Base Sepolia: Signal -> Swap",
    subtitle: "x402 HBAR + USDC/WETH Uniswap",
    prompt: "Find the highest verified seller on ENSv2, pay 0.05 HBAR via x402 for an ETH/USDC signal, and buy the growing currency using our Base Sepolia balance on Uniswap.",
    actionHint: "BUYER_TRADE",
    accent: "pink",
    contextOverrides: {
      pair: "ETH/USDC",
      tradeAmount: 1,
      venuePreference: "UNISWAP_BASE_SEPOLIA",
      humanApproved: true,
    },
  },
  {
    id: "swap-sauce",
    label: "Hedera: Signal -> SaucerSwap",
    subtitle: "x402 HBAR + HBAR/SAUCE Swap",
    prompt: "Evaluate ENSv2 sellers, pay 0.05 HBAR via x402 for HBAR/SAUCE, and trade the stronger currency using our Hedera balance on SaucerSwap Testnet.",
    actionHint: "BUYER_TRADE",
    accent: "emerald",
    contextOverrides: {
      pair: "HBAR/SAUCE",
      tradeAmount: 1,
      venuePreference: "SAUCERSWAP_HEDERA",
      humanApproved: true,
    },
  },
  {
    id: "human-approval",
    label: "Test Guardrail (3 HBAR)",
    subtitle: "Pauses above 2 HBAR threshold",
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
  onChangePolicy,
  onDispatchCommand,
  onApproveTask,
  onRejectApproval,
}: AgentChatWorkspaceProps) {
  const [draft, setDraft] = useState("");
  const [showPolicyBar, setShowPolicyBar] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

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
    <section className="lg:col-span-7 flex flex-col rounded-2xl border border-slate-800/80 bg-[#0b101b]/90 backdrop-blur-md overflow-hidden">
      {/* Chat Workspace Header & Compact Risk Policy Controls */}
      <div className="border-b border-slate-800/80 px-5 py-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/15 text-cyan-300">
              <Bot className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-white">
                Receipts Buyer Agent Command Chat
              </h2>
              <p className="font-mono text-[11px] text-slate-400">
                Groq Reasoning · ENSv2 Sepolia · Blocky402 x402 · Guardrails
              </p>
            </div>
          </div>

          <button
            onClick={() => setShowPolicyBar((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-[11px] transition ${
              showPolicyBar
                ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
                : "border-slate-700 bg-slate-900/70 text-slate-300 hover:border-slate-600"
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span>
              Guardrails: ≥{policy.minVerifiedWinRate}% · Cap {policy.maxTradeCap} · Approve &gt;
              {policy.humanApprovalThreshold}
            </span>
          </button>
        </div>

        <AnimatePresence initial={false}>
          {showPolicyBar && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden"
            >
              <div className="mt-3 grid grid-cols-2 gap-2.5 rounded-xl border border-slate-800 bg-[#060912]/80 p-3 text-xs sm:grid-cols-5">
                <div>
                  <label className="block font-mono text-[10px] text-slate-400">Pair</label>
                  <select
                    value={policy.pair}
                    onChange={(e) =>
                      onChangePolicy({ ...policy, pair: e.target.value as MarketPair })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="HBAR/SAUCE">HBAR / SAUCE</option>
                    <option value="ETH/USDC">ETH / USDC</option>
                  </select>
                </div>

                <div>
                  <label className="block font-mono text-[10px] text-slate-400">DEX Venue</label>
                  <select
                    value={policy.venuePreference}
                    onChange={(e) =>
                      onChangePolicy({
                        ...policy,
                        venuePreference: e.target.value as VenuePreference,
                      })
                    }
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-2 py-1.5 text-xs text-white focus:border-cyan-500 focus:outline-none"
                  >
                    <option value="AUTO">Auto-Route</option>
                    <option value="SAUCERSWAP_HEDERA">SaucerSwap</option>
                    <option value="UNISWAP_BASE_SEPOLIA">Uniswap</option>
                    <option value="BOTH">Both DEXs</option>
                  </select>
                </div>

                <div>
                  <label className="block font-mono text-[10px] text-slate-400">
                    Min Verified %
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
                    Trade Size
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
                    Approve Above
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

                {/* Inline Interactive Human Approval Card */}
                {t?.status === "NEEDS_HUMAN_APPROVAL" && t.humanApprovalParams && (
                  <div className="rounded-xl border border-amber-500/50 bg-amber-950/25 p-3.5">
                    <div className="flex items-start gap-2.5">
                      <Wallet className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
                      <div className="flex-1">
                        <div className="font-semibold text-amber-200">
                          Human-in-the-Loop Approval Required
                        </div>
                        <p className="mt-1 text-[11px] text-amber-100/80">
                          {t.guardrailReason}
                        </p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <button
                            disabled={isRunning}
                            onClick={() => onApproveTask(t)}
                            className="rounded-lg bg-amber-400 px-3 py-1.5 text-xs font-semibold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                          >
                            Approve &amp; Execute Swap
                          </button>
                          <button
                            disabled={isRunning}
                            onClick={() => onRejectApproval(turn.id)}
                            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-300 hover:text-white disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* Streaming / Completed Steps */}
                {turn.steps && turn.steps.length > 0 && (
                  <div className="space-y-1.5 border-t border-slate-800/70 pt-2.5">
                    {turn.steps.map((s, idx) => {
                      const isBad =
                        s.step.includes("ABORT") ||
                        s.step.includes("REJECT") ||
                        s.step.includes("CAUGHT") ||
                        s.step === "FAILED";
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
                            <span className="font-mono font-semibold text-slate-200">
                              {s.step}
                            </span>{" "}
                            <span className="text-slate-400 break-words">{s.detail}</span>
                            {s.txUrl && (
                              <a
                                href={s.txUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="ml-2 inline-flex items-center gap-0.5 font-mono text-cyan-400 hover:underline"
                              >
                                Tx Proof <ExternalLink className="h-2.5 w-2.5" />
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

      {/* Suggested One-Click Operations & Chat Composer */}
      <div className="border-t border-slate-800/80 bg-[#060912]/85 p-4 space-y-3">
        <div>
          <div className="mb-2 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-slate-400">
            <Sparkles className="h-3 w-3 text-cyan-400" />
            <span>Suggested Operations (Click to Execute Real Onchain Action)</span>
          </div>
          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
            {SUGGESTED_OPERATIONS.map((chip) => (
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
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="relative flex items-center gap-2">
          <div className="relative flex-1">
            <input
              type="text"
              value={draft}
              disabled={isRunning}
              onChange={(e) => setDraft(e.target.value)}
              placeholder='Ask agent or run trade (e.g. "Why did you prune fakealpha?" or "Swap 1 HBAR for SAUCE")...'
              className="w-full rounded-xl border border-slate-700/90 bg-slate-900/90 py-2.5 pl-3.5 pr-4 text-xs text-white placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none disabled:opacity-60"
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
