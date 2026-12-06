"use client";

import React from "react";
import {
  AlertTriangle,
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
  num: string;
  id: string;
  title: string;
  protocol: string;
  matchSteps: string[];
  failSteps?: string[];
  icon: React.ComponentType<{ className?: string }>;
}

const STAGES: StageDef[] = [
  {
    num: "01",
    id: "discover",
    title: "Discover",
    protocol: "Sepolia ENSv2",
    matchSteps: ["INTENT_ROUTING", "ENS_DISCOVERY"],
    icon: Globe,
  },
  {
    num: "02",
    id: "verify",
    title: "Verify",
    protocol: "HCS + Policy",
    matchSteps: [
      "GROQ_EVALUATION",
      "GROQ_REASONED",
      "SELLER_SELECTED",
      "UNISWAP_ORACLE",
      "WALLET_BALANCES",
      "GUARDRAILS_PASSED",
      "NEEDS_HUMAN_APPROVAL",
      "GUARDRAIL_REJECTED",
      "ABORTED",
      "HCS_CAUGHT_BACKDATE",
    ],
    failSteps: ["GUARDRAIL_REJECTED", "ABORTED", "HCS_CAUGHT_BACKDATE"],
    icon: ShieldCheck,
  },
  {
    num: "03",
    id: "pay",
    title: "Pay",
    protocol: "x402 HBAR",
    matchSteps: ["X402_PAYMENT", "SIGNAL_UNLOCKED", "HCS_COMMITS", "CHEATER_ATTEMPT"],
    icon: Coins,
  },
  {
    num: "04",
    id: "execute",
    title: "Execute",
    protocol: "Uniswap / SaucerSwap",
    matchSteps: [
      "SAUCERSWAP_EXEC",
      "SAUCERSWAP_CONFIRMED",
      "UNISWAP_EXEC",
      "UNISWAP_CONFIRMED",
      "HCS_REVEALS",
      "ENS_PRUNED",
    ],
    icon: RefreshCw,
  },
  {
    num: "05",
    id: "audit",
    title: "Audit",
    protocol: "Hedera HCS",
    matchSteps: ["HCS_AUDIT", "HCS_MIRROR_AUDIT", "ENS_SYNCED", "CONTEXT_LOADED"],
    icon: FileCheck2,
  },
];

function describeActiveStep(stepName: string): string {
  switch (stepName) {
    case "INTENT_ROUTING":
      return "Interpreting your instruction...";
    case "ENS_DISCOVERY":
      return "Resolving seller records on Sepolia ENSv2...";
    case "GROQ_EVALUATION":
    case "GROQ_REASONED":
      return "Evaluating verified track records...";
    case "SELLER_SELECTED":
      return "Selected highest verified seller";
    case "X402_PAYMENT":
      return "Settling 0.05 HBAR via x402...";
    case "SIGNAL_UNLOCKED":
      return "Live trading signal unlocked";
    case "WALLET_BALANCES":
      return "Checking held Base Sepolia & Hedera balances...";
    case "GUARDRAILS_PASSED":
      return "Passed deterministic safety policy";
    case "NEEDS_HUMAN_APPROVAL":
      return "Awaiting your explicit trade approval";
    case "UNISWAP_EXEC":
    case "SAUCERSWAP_EXEC":
      return "Executing swap onchain...";
    case "UNISWAP_CONFIRMED":
    case "SAUCERSWAP_CONFIRMED":
      return "Swap confirmed onchain";
    case "HCS_AUDIT":
      return "Recording immutable evidence on Hedera HCS...";
    default:
      return stepName ? "Processing agent workflow..." : "Ready";
  }
}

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
    <section className="rounded-2xl border border-slate-800/80 bg-[#0b101b]/90 px-4 py-3 backdrop-blur-md">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              isRunning
                ? "bg-sky-400"
                : status === "NEEDS_HUMAN_APPROVAL"
                  ? "bg-amber-400"
                  : status === "EXECUTED" || status === "COMPLETED"
                    ? "bg-emerald-400"
                    : status === "FAILED" || status === "REJECTED_BY_GUARDRAIL"
                      ? "bg-rose-400"
                      : "bg-slate-600"
            }`}
          />
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-slate-300">
            Execution Progress
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-400">
          {isRunning
            ? describeActiveStep(lastStepName)
            : status
              ? `Status: ${status.replace(/_/g, " ")}`
              : "Ready — choose an action or ask your agent below"}
        </span>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {STAGES.map((stage, idx) => {
          const matched = stage.matchSteps.some((m) => seenStepNames.has(m));
          const isWarning =
            matched &&
            (stage.failSteps?.some((f) => seenStepNames.has(f)) ||
              (stage.id === "verify" && status === "NEEDS_HUMAN_APPROVAL"));
          const isCompleted =
            matched && !isWarning && (!isRunning || idx < activeIdx);
          const isActive = isRunning && idx === activeIdx;
          const Icon = stage.icon;

          return (
            <div
              key={stage.id}
              className={`rounded-xl border px-3 py-2 transition ${
                isWarning
                  ? "border-amber-500/45 bg-amber-950/20"
                  : isActive
                    ? "border-sky-500/50 bg-sky-950/25"
                    : isCompleted
                      ? "border-emerald-500/35 bg-emerald-950/15"
                      : "border-slate-800/80 bg-[#070b14]"
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[10px] text-slate-500">{stage.num}</span>
                  <span className="text-xs font-semibold text-slate-100">{stage.title}</span>
                </div>
                {isWarning ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
                ) : isCompleted ? (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isActive ? "animate-spin text-sky-400" : "text-slate-600"
                    }`}
                  />
                )}
              </div>
              <p className="mt-0.5 font-mono text-[10px] text-slate-400">{stage.protocol}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
