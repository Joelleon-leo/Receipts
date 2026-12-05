"use client";

import React from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Coins,
  FileCheck2,
  Globe,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import type { AgentTaskStatus, BuyerStep } from "./types";

interface ProtocolPipelineProps {
  steps: BuyerStep[];
  isRunning: boolean;
  status?: AgentTaskStatus;
}

interface StageDef {
  id: string;
  title: string;
  protocol: string;
  matchSteps: string[];
  failSteps?: string[];
  icon: React.ComponentType<{ className?: string }>;
}

const STAGES: StageDef[] = [
  {
    id: "ens",
    title: "ENSv2 Discovery",
    protocol: "Sepolia ENSIP-26",
    matchSteps: ["ENS_DISCOVERY", "INTENT_ROUTING"],
    icon: Globe,
  },
  {
    id: "groq",
    title: "Groq Brain",
    protocol: "Tool Reasoning",
    matchSteps: ["GROQ_EVALUATION", "GROQ_REASONED", "SELLER_SELECTED", "UNISWAP_ORACLE"],
    icon: Bot,
  },
  {
    id: "x402",
    title: "x402 Micro-Pay",
    protocol: "Blocky402 HBAR",
    matchSteps: ["X402_PAYMENT", "SIGNAL_UNLOCKED", "HCS_COMMITS", "CHEATER_ATTEMPT"],
    icon: Coins,
  },
  {
    id: "guard",
    title: "Risk Guardrails",
    protocol: "Deterministic Cap",
    matchSteps: ["WALLET_BALANCES", "GUARDRAILS_PASSED", "NEEDS_HUMAN_APPROVAL", "GUARDRAIL_REJECTED", "ABORTED", "HCS_CAUGHT_BACKDATE"],
    failSteps: ["GUARDRAIL_REJECTED", "ABORTED", "HCS_CAUGHT_BACKDATE"],
    icon: ShieldCheck,
  },
  {
    id: "dex",
    title: "DEX Execution",
    protocol: "SaucerSwap / Uni",
    matchSteps: ["SAUCERSWAP_EXEC", "SAUCERSWAP_CONFIRMED", "UNISWAP_EXEC", "UNISWAP_CONFIRMED", "HCS_REVEALS", "ENS_PRUNED"],
    icon: RefreshCw,
  },
  {
    id: "hcs",
    title: "HCS Audit Log",
    protocol: "Mirror Node Proof",
    matchSteps: ["HCS_AUDIT", "HCS_MIRROR_AUDIT", "ENS_SYNCED", "CONTEXT_LOADED"],
    icon: FileCheck2,
  },
];

export default function ProtocolPipeline({
  steps,
  isRunning,
  status,
}: ProtocolPipelineProps) {
  const seenStepNames = new Set(steps.map((s) => s.step));
  const lastStepName = steps[steps.length - 1]?.step ?? "";

  let activeIdx = -1;
  STAGES.forEach((stage, idx) => {
    if (stage.matchSteps.some((m) => seenStepNames.has(m))) {
      activeIdx = idx;
    }
  });

  return (
    <section className="rounded-2xl border border-slate-800/80 bg-[#0b101b]/90 px-4 py-3.5 backdrop-blur-md">
      <div className="mb-2.5 flex items-center justify-between text-xs">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              isRunning
                ? "animate-ping bg-cyan-400"
                : status === "NEEDS_HUMAN_APPROVAL"
                  ? "bg-amber-400"
                  : status === "EXECUTED" || status === "COMPLETED"
                    ? "bg-emerald-400"
                    : "bg-slate-600"
            }`}
          />
          <span className="font-mono font-semibold uppercase tracking-wider text-slate-300">
            Live Verifiable Execution Pipeline
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-400">
          {isRunning
            ? `Streaming: ${lastStepName || "INITIALIZING"}...`
            : status
              ? `Last run: ${status}`
              : "Idle — pick a suggested operation or ask the buyer agent below"}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {STAGES.map((stage, idx) => {
          const matched = stage.matchSteps.some((m) => seenStepNames.has(m));
          const isWarning =
            matched &&
            ((stage.id === "guard" && status === "NEEDS_HUMAN_APPROVAL") ||
              stage.failSteps?.some((f) => seenStepNames.has(f)));
          const isCurrent = isRunning && (idx === activeIdx || (activeIdx === -1 && idx === 0));
          const Icon = stage.icon;

          return (
            <motion.div
              key={stage.id}
              initial={{ opacity: 0.7 }}
              animate={{
                opacity: 1,
                scale: isCurrent ? 1.02 : 1,
              }}
              transition={{ duration: 0.25 }}
              className={`relative flex items-center gap-2.5 rounded-xl border px-3 py-2 transition ${
                isCurrent
                  ? "border-cyan-400/70 bg-cyan-950/35 shadow-[0_0_20px_rgba(34,211,238,0.16)]"
                  : isWarning
                    ? "border-amber-500/60 bg-amber-950/30"
                    : matched
                      ? "border-emerald-500/45 bg-emerald-950/20"
                      : "border-slate-800/80 bg-slate-900/45"
              }`}
            >
              {idx < STAGES.length - 1 && (
                <div
                  className={`pointer-events-none absolute -right-2.5 top-1/2 hidden h-0.5 w-2.5 -translate-y-1/2 lg:block ${
                    isCurrent
                      ? "animate-connector-flow"
                      : matched
                        ? "bg-emerald-500/60"
                        : "bg-slate-800"
                  }`}
                />
              )}

              <div
                className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
                  isCurrent
                    ? "border-cyan-400/50 bg-cyan-500/20 text-cyan-300"
                    : isWarning
                      ? "border-amber-400/50 bg-amber-500/20 text-amber-300"
                      : matched
                        ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                        : "border-slate-700/80 bg-slate-800/70 text-slate-500"
                }`}
              >
                {isCurrent ? (
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                ) : isWarning ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : matched ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <Icon className="h-3.5 w-3.5" />
                )}
              </div>

              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-100">
                  {stage.title}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-400">
                  {stage.protocol}
                </div>
              </div>
            </motion.div>
          );
        })}
      </div>
    </section>
  );
}
