"use client";

import React from "react";
import { ArrowRight, CheckCircle2, ExternalLink, ShieldCheck, XCircle } from "lucide-react";
import type { AgentTaskRecord } from "./types";

interface SwapExecutionReceiptProps {
  task: AgentTaskRecord;
}

export default function SwapExecutionReceipt({ task }: SwapExecutionReceiptProps) {
  const receipt = task.executionReceipt;
  const checks = task.policyChecks;
  const before = task.walletSnapshotBefore;
  const after = task.walletSnapshotAfter;

  if (!receipt && (!checks || checks.length === 0)) {
    return null;
  }

  return (
    <div className="mt-3 rounded-xl border border-emerald-500/30 bg-[#070c17] p-3.5 text-xs">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2.5">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-4 w-4 text-emerald-400" />
          <span className="font-semibold text-slate-100">
            {receipt ? "Execution & Policy Receipt" : "Policy Evaluation Receipt"}
          </span>
          {task.decisionId && (
            <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
              {task.decisionId}
            </span>
          )}
        </div>
        {receipt && (
          <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-300">
            CONFIRMED
          </span>
        )}
      </div>

      {/* Trade Summary */}
      {receipt && (
        <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-lg border border-slate-800/80 bg-[#0b1120] p-2.5 sm:grid-cols-3">
          <div>
            <p className="font-mono text-[10px] uppercase text-slate-500">Swap Executed</p>
            <p className="mt-0.5 flex items-center gap-1 font-mono text-xs font-semibold text-white">
              <span>{receipt.amountInFormatted} {receipt.tokenInSymbol}</span>
              <ArrowRight className="h-3 w-3 text-emerald-400" />
              <span className="text-emerald-300">~{receipt.expectedOutFormatted} {receipt.tokenOutSymbol}</span>
            </p>
            <p className="mt-0.5 text-[10px] text-slate-400">
              Signal {receipt.pair}: {receipt.signalDirection}
            </p>
          </div>

          <div>
            <p className="font-mono text-[10px] uppercase text-slate-500">Venue &amp; Network</p>
            <p className="mt-0.5 font-medium text-slate-200">{receipt.network}</p>
            <p className="mt-0.5 font-mono text-[10px] text-slate-400 truncate">
              {receipt.venue} ({receipt.routerAddressOrId})
            </p>
          </div>

          <div>
            <p className="font-mono text-[10px] uppercase text-slate-500">Settlement</p>
            <p className="mt-0.5 font-mono text-[11px] text-slate-200">{receipt.blockNumberOrTxId}</p>
            {receipt.minOutEnforced && (
              <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                MinOut enforced: {receipt.minOutEnforced}
              </p>
            )}
          </div>
        </div>
      )}

      {/* Before -> After Wallet Snapshot */}
      {(before?.baseSepolia || before?.hederaTestnet) && (after?.baseSepolia || after?.hederaTestnet) && (
        <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
          {before?.baseSepolia && after?.baseSepolia && (
            <div className="rounded-lg border border-slate-800/70 bg-[#0a101d] px-2.5 py-2 font-mono text-[11px]">
              <p className="text-[10px] uppercase text-slate-500">Base Sepolia Balance Delta</p>
              <p className="mt-1 text-slate-300">
                USDC: {before.baseSepolia.usdcFormatted}{" "}
                <span className="text-emerald-400">-&gt;</span>{" "}
                <span className="font-semibold text-white">{after.baseSepolia.usdcFormatted}</span>
              </p>
              <p className="text-slate-300">
                WETH: {before.baseSepolia.wethFormatted}{" "}
                <span className="text-emerald-400">-&gt;</span>{" "}
                <span className="font-semibold text-white">{after.baseSepolia.wethFormatted}</span>
              </p>
            </div>
          )}

          {before?.hederaTestnet && after?.hederaTestnet && (
            <div className="rounded-lg border border-slate-800/70 bg-[#0a101d] px-2.5 py-2 font-mono text-[11px]">
              <p className="text-[10px] uppercase text-slate-500">Hedera Testnet Balance Delta</p>
              <p className="mt-1 text-slate-300">
                HBAR: {before.hederaTestnet.hbarFormatted}{" "}
                <span className="text-emerald-400">-&gt;</span>{" "}
                <span className="font-semibold text-white">{after.hederaTestnet.hbarFormatted}</span>
              </p>
              <p className="text-slate-300">
                SAUCE: {before.hederaTestnet.sauceFormatted}{" "}
                <span className="text-emerald-400">-&gt;</span>{" "}
                <span className="font-semibold text-white">{after.hederaTestnet.sauceFormatted}</span>
              </p>
            </div>
          )}
        </div>
      )}

      {/* Deterministic Policy Checks */}
      {checks && checks.length > 0 && (
        <div className="mt-2.5">
          <p className="font-mono text-[10px] uppercase text-slate-500">Why this decision was authorized</p>
          <div className="mt-1.5 grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {checks.map((c) => (
              <div
                key={c.label}
                className="flex items-start gap-1.5 rounded-md border border-slate-800/70 bg-[#0a0f1c] px-2 py-1.5"
              >
                {c.passed ? (
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-400" />
                ) : (
                  <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                )}
                <div className="min-w-0">
                  <p className="font-medium text-slate-200">{c.label}</p>
                  <p className="truncate font-mono text-[10px] text-slate-400">{c.detail}</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Explorer Links */}
      {receipt && (
        <div className="mt-2.5 flex flex-wrap gap-2">
          <a
            href={receipt.explorerUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/35 bg-emerald-500/10 px-2 py-1 font-mono text-[10px] text-emerald-200 hover:border-emerald-400/70"
          >
            View Swap Receipt <ExternalLink className="h-3 w-3" />
          </a>
          {task.x402TxUrl && (
            <a
              href={task.x402TxUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-[10px] text-slate-200 hover:border-slate-500"
            >
              x402 Payment <ExternalLink className="h-3 w-3" />
            </a>
          )}
          {task.decisionAuditTxUrl && (
            <a
              href={task.decisionAuditTxUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md border border-purple-500/35 bg-purple-500/10 px-2 py-1 font-mono text-[10px] text-purple-200 hover:border-purple-400/70"
            >
              HCS Audit Proof <ExternalLink className="h-3 w-3" />
            </a>
          )}
        </div>
      )}
    </div>
  );
}
