"use client";

import React, { useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  Bot,
  CheckCircle2,
  ChevronDown,
  Clock,
  ExternalLink,
  History,
  Play,
  ShieldAlert,
  ShieldCheck,
  Wallet,
  XCircle,
} from "lucide-react";
import type { AgentTaskRecord, SellerRow } from "./types";

interface MarketplaceAndTasksPanelProps {
  sellers: SellerRow[];
  tasks: AgentTaskRecord[];
  loading: boolean;
  onInspectSeller: (seller: SellerRow) => void;
  onReplayTask: (task: AgentTaskRecord) => void;
}

type LeftTab = "leaderboard" | "tasks";
type TaskFilter = "ALL" | "EXECUTED" | "APPROVAL" | "AUDITS";

export default function MarketplaceAndTasksPanel({
  sellers,
  tasks,
  loading,
  onInspectSeller,
  onReplayTask,
}: MarketplaceAndTasksPanelProps) {
  const [activeTab, setActiveTab] = useState<LeftTab>("leaderboard");
  const [taskFilter, setTaskFilter] = useState<TaskFilter>("ALL");
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const filteredTasks = tasks.filter((t) => {
    if (taskFilter === "EXECUTED") return t.status === "EXECUTED";
    if (taskFilter === "APPROVAL") return t.status === "NEEDS_HUMAN_APPROVAL";
    if (taskFilter === "AUDITS") {
      return (
        t.operation === "AUDIT_MARKETPLACE" ||
        t.operation === "SIMULATE_CHEATER" ||
        t.operation === "RUN_GRADED_ROUND"
      );
    }
    return true;
  });

  return (
    <section className="lg:col-span-5 flex flex-col rounded-2xl border border-slate-800/80 bg-[#0b101b]/90 p-5 backdrop-blur-md">
      {/* Segmented Tab Switcher */}
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-3.5">
        <div className="inline-flex rounded-xl border border-slate-800 bg-[#060912] p-1">
          {(
            [
              {
                id: "leaderboard" as const,
                label: "Verified Sellers",
                count: sellers.length,
                icon: Activity,
              },
              {
                id: "tasks" as const,
                label: "Agent Tasks Done",
                count: tasks.length,
                icon: History,
              },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`relative flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                  active ? "text-white" : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="leftTabIndicator"
                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                    className="absolute inset-0 rounded-lg border border-slate-700/80 bg-slate-800/80"
                  />
                )}
                <Icon className="relative z-10 h-3.5 w-3.5" />
                <span className="relative z-10">{tab.label}</span>
                <span className="relative z-10 rounded-full bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TAB 1: Verified ENSv2 Marketplace Leaderboard */}
      {activeTab === "leaderboard" ? (
        <div className="mt-4 space-y-3">
          {loading ? (
            <div className="space-y-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-32 animate-pulse rounded-xl border border-slate-800/80 bg-slate-900/40"
                />
              ))}
            </div>
          ) : sellers.length === 0 ? (
            <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-500">
              No marketplace sellers loaded yet. Ensure the backend API is running cleanly.
            </div>
          ) : (
            sellers.map((seller, idx) => {
              const status = seller.ens?.status ?? seller.status;
              const isPruned = status === "PRUNED" || seller.cheatCount > 0;
              const verifiedPct = seller.ens?.verifiedWinRate ?? seller.verifiedWinRate;
              const claimedPct = seller.ens?.claimedWinRate ?? seller.claimedWinRate;

              return (
                <motion.div
                  key={seller.sellerId}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: idx * 0.06 }}
                  onClick={() => onInspectSeller(seller)}
                  className={`group cursor-pointer rounded-xl border p-4 transition-all ${
                    isPruned
                      ? "border-rose-500/35 bg-rose-950/15 hover:border-rose-400/60"
                      : "border-slate-800/90 bg-slate-900/45 hover:border-emerald-500/45 hover:bg-slate-900/75"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-semibold text-white group-hover:text-cyan-300 transition">
                          {seller.ensName}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                            isPruned
                              ? "border border-rose-500/40 bg-rose-500/15 text-rose-300"
                              : "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                          }`}
                        >
                          {isPruned ? (
                            <ShieldAlert className="h-3 w-3" />
                          ) : (
                            <ShieldCheck className="h-3 w-3" />
                          )}
                          {isPruned ? "PRUNED" : "ACTIVE"}
                        </span>
                      </div>
                      <div className="mt-1 font-mono text-[11px] text-slate-400">
                        {seller.wins}W / {seller.losses}L · {seller.hiddenLosses} hidden ·{" "}
                        <span className={seller.cheatCount > 0 ? "font-semibold text-rose-400" : ""}>
                          {seller.cheatCount} cheats
                        </span>
                      </div>
                    </div>

                    <div className="text-right">
                      <div
                        className={`font-mono text-xl font-bold tabular-nums ${
                          isPruned ? "text-rose-400" : "text-emerald-400"
                        }`}
                      >
                        {verifiedPct}%
                      </div>
                      <div className="font-mono text-[10px] text-slate-500">
                        claimed {claimedPct}%
                      </div>
                    </div>
                  </div>

                  {/* Animated Claimed vs Verified Comparison Bars */}
                  <div className="mt-3 space-y-1.5">
                    <div className="flex items-center gap-2 text-[10px] font-mono text-slate-500">
                      <span className="w-14 shrink-0">VERIFIED</span>
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-slate-800">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${Math.min(100, Math.max(2, verifiedPct))}%` }}
                          transition={{ duration: 0.7, ease: "easeOut" }}
                          className={`h-full rounded-full ${
                            isPruned ? "bg-rose-500" : "bg-emerald-400"
                          }`}
                        />
                      </div>
                    </div>
                    <div className="flex items-center gap-2 text-[10px] font-mono text-slate-500">
                      <span className="w-14 shrink-0">CLAIMED</span>
                      <div className="h-1 flex-1 overflow-hidden rounded-full bg-slate-800/70">
                        <div
                          style={{ width: `${Math.min(100, claimedPct)}%` }}
                          className="h-full rounded-full bg-slate-500/70"
                        />
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-slate-800/70 pt-2.5 text-[11px]">
                    <span className="text-slate-400 group-hover:text-slate-200 transition">
                      Inspect HCS Receipts →
                    </span>
                    <div className="flex items-center gap-3 font-mono">
                      {seller.ens?.ensAppUrl && (
                        <a
                          href={seller.ens.ensAppUrl}
                          target="_blank"
                          rel="noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-sky-400 hover:underline"
                        >
                          ENS <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                      <a
                        href={seller.hashScanTopicUrl}
                        target="_blank"
                        rel="noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-purple-300 hover:underline"
                      >
                        HCS <ExternalLink className="h-3 w-3" />
                      </a>
                    </div>
                  </div>
                </motion.div>
              );
            })
          )}
        </div>
      ) : (
        /* TAB 2: Entire Agent Tasks Executed History */
        <div className="mt-4 flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: "ALL", label: "All" },
                { id: "EXECUTED", label: "Executed" },
                { id: "APPROVAL", label: "Approval Gate" },
                { id: "AUDITS", label: "Audits & Traps" },
              ] as const
            ).map((f) => (
              <button
                key={f.id}
                onClick={() => setTaskFilter(f.id)}
                className={`rounded-lg border px-2.5 py-1 font-mono text-[11px] transition ${
                  taskFilter === f.id
                    ? "border-cyan-500/60 bg-cyan-500/15 text-cyan-200"
                    : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          <div className="max-h-[540px] space-y-2.5 overflow-y-auto pr-1">
            {filteredTasks.length === 0 ? (
              <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-500">
                No tasks match this filter yet. Trigger any Suggested Operation in the Agent Chat!
              </div>
            ) : (
              filteredTasks.map((task) => {
                const isOpen = expandedTaskId === task.taskId;
                const isSuccess =
                  task.status === "EXECUTED" || task.status === "COMPLETED";
                const isApproval = task.status === "NEEDS_HUMAN_APPROVAL";

                return (
                  <div
                    key={task.taskId}
                    className="overflow-hidden rounded-xl border border-slate-800/90 bg-slate-900/50 transition hover:border-slate-700"
                  >
                    <button
                      onClick={() =>
                        setExpandedTaskId(isOpen ? null : task.taskId)
                      }
                      className="flex w-full items-start justify-between gap-3 p-3.5 text-left"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isSuccess ? (
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                          ) : isApproval ? (
                            <Wallet className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-400" />
                          )}
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                            {task.operation}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                              isSuccess
                                ? "bg-emerald-500/15 text-emerald-300"
                                : isApproval
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-rose-500/20 text-rose-300"
                            }`}
                          >
                            {task.status}
                          </span>
                          {task.durationMs && (
                            <span className="inline-flex items-center gap-0.5 font-mono text-[10px] text-slate-500">
                              <Clock className="h-2.5 w-2.5" />
                              {(task.durationMs / 1000).toFixed(1)}s
                            </span>
                          )}
                        </div>
                        <div className="truncate text-xs font-medium text-slate-200">
                          {task.prompt}
                        </div>
                        <div className="line-clamp-2 text-[11px] text-slate-400">
                          {task.summary}
                        </div>
                      </div>

                      <ChevronDown
                        className={`mt-1 h-4 w-4 shrink-0 text-slate-500 transition-transform ${
                          isOpen ? "rotate-180 text-white" : ""
                        }`}
                      />
                    </button>

                    <AnimatePresence initial={false}>
                      {isOpen && (
                        <motion.div
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: "auto", opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{ duration: 0.2 }}
                          className="border-t border-slate-800/80 bg-[#060912]/80 px-3.5 py-3 text-xs space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-slate-500">
                            <span>{new Date(task.createdAtIso).toLocaleString()}</span>
                            <button
                              onClick={() => onReplayTask(task)}
                              className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-[10px] font-semibold text-cyan-300 hover:bg-cyan-500/20"
                            >
                              <Play className="h-2.5 w-2.5" /> Run Again
                            </button>
                          </div>

                          {task.groqReasoning && (
                            <div className="rounded-lg border border-slate-800 bg-slate-900/70 p-2.5 text-[11px] text-slate-300">
                              <span className="inline-flex items-center gap-1 font-semibold text-cyan-300">
                                <Bot className="h-3 w-3" /> Groq Reasoning:
                              </span>{" "}
                              {task.groqReasoning}
                            </div>
                          )}

                          {/* Proof Links Row */}
                          <div className="flex flex-wrap gap-2 font-mono text-[11px]">
                            {task.ensExplorerUrl && (
                              <a
                                href={task.ensExplorerUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-sky-300 hover:underline"
                              >
                                ENS <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                            {task.x402TxUrl && (
                              <a
                                href={task.x402TxUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-purple-300 hover:underline"
                              >
                                x402 Tx <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                            {task.saucerSwapTxUrl && (
                              <a
                                href={task.saucerSwapTxUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-300 hover:underline"
                              >
                                SaucerSwap <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                            {task.uniswapTxUrl && (
                              <a
                                href={task.uniswapTxUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-pink-500/30 bg-pink-500/10 px-2 py-0.5 text-pink-300 hover:underline"
                              >
                                Uniswap Tx <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                            {task.decisionAuditTxUrl && (
                              <a
                                href={task.decisionAuditTxUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 rounded border border-purple-500/30 bg-purple-500/10 px-2 py-0.5 text-purple-300 hover:underline"
                              >
                                HCS Audit <ExternalLink className="h-2.5 w-2.5" />
                              </a>
                            )}
                          </div>

                          {/* Step-by-Step Trace */}
                          {task.steps.length > 0 && (
                            <div className="space-y-1 border-t border-slate-800/70 pt-2">
                              {task.steps.map((st, sIdx) => (
                                <div
                                  key={`${st.step}-${sIdx}`}
                                  className="flex items-start justify-between gap-2 text-[11px]"
                                >
                                  <div className="min-w-0">
                                    <span className="font-mono font-semibold text-slate-300">
                                      [{st.step}]
                                    </span>{" "}
                                    <span className="text-slate-400 break-words">
                                      {st.detail}
                                    </span>
                                  </div>
                                  {st.txUrl && (
                                    <a
                                      href={st.txUrl}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="shrink-0 font-mono text-cyan-400 hover:underline"
                                    >
                                      Proof
                                    </a>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </section>
  );
}
