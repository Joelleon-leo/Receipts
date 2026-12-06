"use client";

import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  CheckCircle2,
  ChevronDown,
  ExternalLink,
  Fingerprint,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import type { GradedWindow, SellerRow } from "./types";

interface AuditDrawerProps {
  seller: SellerRow | null;
  onClose: () => void;
}

interface ClientProofCheck {
  computedHex: string;
  matches: boolean;
  timingOk: boolean;
  preimageFormat: string;
}

async function sha256HexBrowser(input: string): Promise<string> {
  const bytes = new TextEncoder().encode(input);
  const digest = await window.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function buildPreimageForWindow(h: GradedWindow, ensName: string): {
  preimage: string;
  formatLabel: string;
} | null {
  if (!h.predictedDirection || !h.salt || h.targetMovePct === null || h.targetMovePct === undefined) {
    return null;
  }

  if (
    h.commitmentFormat === "v2-canonical-json" &&
    h.windowStartMs !== undefined &&
    h.windowEndMs !== undefined
  ) {
    return {
      formatLabel: "v2 canonical JSON",
      preimage: JSON.stringify({
        direction: h.predictedDirection,
        ensName,
        pair: h.pair,
        salt: h.salt,
        sellerId: h.sellerId,
        targetMovePct: Number(h.targetMovePct.toFixed(4)),
        version: "2",
        windowEndMs: h.windowEndMs,
        windowId: h.windowId,
        windowStartMs: h.windowStartMs,
      }),
    };
  }

  return {
    formatLabel: "v1 pipe-delimited",
    preimage: `${h.windowId}|${h.pair}|${h.predictedDirection}|${h.targetMovePct.toFixed(4)}|${h.salt}`,
  };
}

export default function AuditDrawer({ seller, onClose }: AuditDrawerProps) {
  const [expandedWindowKey, setExpandedWindowKey] = useState<string | null>(null);
  const [proofChecks, setProofChecks] = useState<Record<string, ClientProofCheck>>({});

  useEffect(() => {
    if (!seller) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [seller, onClose]);

  const handleVerifyInBrowser = async (h: GradedWindow, ensName: string) => {
    const key = `${h.windowId}-${h.commitSequenceNumber}`;
    const built = buildPreimageForWindow(h, ensName);
    if (!built || !h.commitmentHash) return;

    const computedHex = await sha256HexBrowser(built.preimage);
    const matches = computedHex === h.commitmentHash;
    const timingOk =
      h.commitConsensusIso && h.windowStartIso
        ? new Date(h.commitConsensusIso).getTime() < new Date(h.windowStartIso).getTime()
        : h.verdict !== "CHEATER_BACKDATED";

    setProofChecks((prev) => ({
      ...prev,
      [key]: {
        computedHex,
        matches,
        timingOk,
        preimageFormat: built.formatLabel,
      },
    }));
  };

  return (
    <AnimatePresence>
      {seller && (
        <motion.div
          key="audit-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="fixed inset-0 z-50 flex justify-end bg-black/75 backdrop-blur-sm"
          onClick={onClose}
        >
          <motion.aside
            key="audit-panel"
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 32 }}
            onClick={(e) => e.stopPropagation()}
            className="h-full w-full max-w-xl overflow-y-auto border-l border-slate-800 bg-[#080d19] p-6 shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-start justify-between border-b border-slate-800/80 pb-4">
              <div>
                <p className="font-mono text-[10px] uppercase tracking-wider text-sky-400">
                  Cryptographic Proof Inspector
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <h3 className="font-mono text-lg font-bold text-white">
                    {seller.ensName}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      seller.status === "PRUNED"
                        ? "border border-rose-500/40 bg-rose-500/15 text-rose-300"
                        : "border border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    }`}
                  >
                    {seller.status === "PRUNED" ? (
                      <ShieldAlert className="h-3 w-3" />
                    ) : (
                      <ShieldCheck className="h-3 w-3" />
                    )}
                    {seller.status}
                  </span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  {seller.totalGraded} graded windows · {seller.wins}W / {seller.losses}L /{" "}
                  {seller.hiddenLosses} unrevealed · {seller.cheatCount} cheats
                </p>
              </div>
              <button
                onClick={onClose}
                aria-label="Close proof inspector"
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* ENSv2 Identity & Evidence Pointer */}
            {seller.ens && (
              <div className="mt-4 space-y-2 rounded-xl border border-sky-500/25 bg-sky-950/15 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sky-300">
                    ENSv2 Identity &amp; Reputation Pointer (Sepolia)
                  </span>
                  <a
                    href={seller.ens.ensAppUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-400 hover:underline"
                  >
                    View ENS <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="grid grid-cols-1 gap-1 font-mono text-[11px] text-slate-300 sm:grid-cols-2">
                  <div>
                    <span className="text-slate-500">ai.verifiedWinRate:</span>{" "}
                    <span className="text-emerald-300">{seller.ens.verifiedWinRate == null ? "Unavailable" : seller.ens.verifiedWinRate + "%"}</span>
                  </div>

                  <div>
                    <span className="text-slate-500">ai.cheatCount:</span>{" "}
                    <span className={seller.ens.cheatCount > 0 ? "text-rose-400" : ""}>
                      {seller.ens.cheatCount}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">payment-preference:</span>{" "}
                    <span className="text-purple-300">{seller.ens.paymentPreference ?? "n/a"}</span>
                  </div>
                </div>
                {seller.ens.reputationSource && (
                  <div className="truncate font-mono text-[11px] text-slate-400">
                    <span className="text-slate-500">ai.reputationSource:</span>{" "}
                    {seller.ens.reputationSource}
                  </div>
                )}
              </div>
            )}

            {/* Round-by-Round Evidence */}
            <div className="mt-5 space-y-3">
              {seller.history.length === 0 ? (
                <p className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-500">
                  No graded commit-reveal windows found on topic {seller.hcsTopicId} yet.
                </p>
              ) : (
                [...seller.history].reverse().map((h) => {
                  const key = `${h.windowId}-${h.commitSequenceNumber}`;
                  const isWin = h.verdict === "WIN";
                  const isCheat =
                    h.verdict === "CHEATER_BACKDATED" ||
                    h.verdict === "CHEATER_TAMPERED" ||
                    h.verdict === "AUTO_LOSS_NO_REVEAL";
                  const expanded = expandedWindowKey === key;
                  const browserCheck = proofChecks[key];
                  const canVerify = Boolean(
                    h.commitmentHash &&
                      h.salt &&
                      h.predictedDirection &&
                      h.targetMovePct !== null &&
                      h.targetMovePct !== undefined
                  );

                  return (
                    <div
                      key={key}
                      className={`rounded-xl border p-3.5 text-xs ${
                        isCheat
                          ? "border-rose-500/40 bg-rose-950/20"
                          : isWin
                            ? "border-emerald-500/35 bg-emerald-950/15"
                            : "border-slate-800 bg-slate-900/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-semibold text-slate-200">
                          {h.windowId} · {h.pair}
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono text-[10px] font-bold ${
                            isCheat
                              ? "bg-rose-500/20 text-rose-300"
                              : isWin
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-slate-800 text-slate-300"
                          }`}
                        >
                          {h.verdict}
                        </span>
                      </div>

                      <p className="mt-1.5 text-slate-300">{h.reason}</p>

                      {h.startPriceUsd !== null && (
                        <div className="mt-2 font-mono text-[11px] text-slate-400">
                          Reference: {h.startPriceUsd.toFixed(4)} -&gt;{" "}
                          {h.endPriceUsd?.toFixed(4) ?? "pending"} | Predicted:{" "}
                          <span className="text-slate-100">
                            {h.predictedDirection ?? "HIDDEN"}
                          </span>
                        </div>
                      )}

                      {/* Client-side Browser SHA-256 Verification Result */}
                      {browserCheck && (
                        <div
                          className={`mt-2.5 rounded-lg border px-2.5 py-2 font-mono text-[11px] ${
                            browserCheck.matches && browserCheck.timingOk
                              ? "border-emerald-500/40 bg-emerald-950/25 text-emerald-200"
                              : "border-rose-500/40 bg-rose-950/25 text-rose-200"
                          }`}
                        >
                          <div className="flex items-center gap-1.5 font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>
                              Browser SHA-256: {browserCheck.matches ? "MATCH" : "MISMATCH"} · Timing:{" "}
                              {browserCheck.timingOk ? "BEFORE WINDOW" : "LATE / INVALID"}
                            </span>
                          </div>
                          <p className="mt-1 break-all text-[10px] text-slate-300">
                            Recomputed ({browserCheck.preimageFormat}): {browserCheck.computedHex}
                          </p>
                        </div>
                      )}

                      {/* Actions Row */}
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/70 pt-2 font-mono text-[11px]">
                        <div className="flex items-center gap-2">
                          {canVerify && (
                            <button
                              onClick={() => void handleVerifyInBrowser(h, seller.ensName)}
                              className="inline-flex items-center gap-1 rounded-md border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-200 hover:bg-sky-500/20"
                            >
                              <Fingerprint className="h-3 w-3" />
                              Verify SHA-256 in Browser
                            </button>
                          )}
                          <button
                            onClick={() => setExpandedWindowKey(expanded ? null : key)}
                            className="inline-flex items-center gap-1 text-[10px] text-slate-400 hover:text-slate-200"
                          >
                            <span>{expanded ? "Hide" : "Raw"} evidence</span>
                            <ChevronDown
                              className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
                            />
                          </button>
                        </div>

                        <a
                          href={h.hashScanTopicUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-purple-300 hover:underline"
                        >
                          View HCS #{h.commitSequenceNumber} <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>

                      {/* Expandable Raw Cryptographic Evidence */}
                      {expanded && (
                        <div className="mt-2.5 space-y-1 rounded-lg border border-slate-800 bg-[#050811] p-2.5 font-mono text-[10px] text-slate-400">
                          <div>
                            Consensus: {h.commitConsensusTimestamp ?? h.commitConsensusIso} (Seq #{h.commitSequenceNumber}, Reveal{" "}
                            {h.revealSequenceNumber !== null ? `#${h.revealSequenceNumber}` : "NONE"})
                          </div>
                          {h.commitmentHash && (
                            <div className="break-all">Commit SHA-256: {h.commitmentHash}</div>
                          )}
                          {h.salt && <div className="break-all">Salt: {h.salt}</div>}
                          {h.priceSource && <div>Reference source: {h.priceSource}</div>}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </motion.aside>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
