"use client";

import React from "react";
import { AnimatePresence, motion } from "framer-motion";
import { ExternalLink, ShieldAlert, ShieldCheck, X } from "lucide-react";
import type { SellerRow } from "./types";

interface AuditDrawerProps {
  seller: SellerRow | null;
  onClose: () => void;
}

export default function AuditDrawer({ seller, onClose }: AuditDrawerProps) {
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
            <div className="flex items-start justify-between border-b border-slate-800/80 pb-4">
              <div>
                <div className="flex items-center gap-2">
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
                  Cryptographic Hedera HCS Commit-Reveal Receipts ({seller.history.length} rounds)
                </p>
              </div>
              <button
                onClick={onClose}
                className="rounded-lg border border-slate-800 bg-slate-900 p-1.5 text-slate-400 transition hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {seller.ens && (
              <div className="mt-4 space-y-2 rounded-xl border border-sky-500/25 bg-sky-950/15 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-sky-300">
                    Live ENSv2 Sepolia Text Records (ENSIP-26 &amp; ENSIP-31)
                  </span>
                  <a
                    href={seller.ens.ensAppUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[11px] text-sky-400 hover:underline"
                  >
                    Open ENS App <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="grid grid-cols-1 gap-1 font-mono text-[11px] text-slate-300 sm:grid-cols-2">
                  <div>
                    <span className="text-slate-500">ai.verifiedWinRate:</span>{" "}
                    <span className="text-emerald-300">{seller.ens.verifiedWinRate ?? 0}%</span>
                  </div>
                  <div>
                    <span className="text-slate-500">ai.claimedWinRate:</span>{" "}
                    <span>{seller.ens.claimedWinRate ?? 0}%</span>
                  </div>
                  <div>
                    <span className="text-slate-500">ai.cheatCount:</span>{" "}
                    <span className={seller.ens.cheatCount > 0 ? "text-rose-400" : ""}>
                      {seller.ens.cheatCount}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">pay.preferred:</span>{" "}
                    <span className="text-purple-300">{seller.ens.paymentPreference ?? "n/a"}</span>
                  </div>
                </div>
                {seller.ens.endpoint && (
                  <div className="truncate font-mono text-[11px] text-slate-400">
                    <span className="text-slate-500">ai.endpoint:</span> {seller.ens.endpoint}
                  </div>
                )}
              </div>
            )}

            <div className="mt-5 space-y-3">
              {seller.history.length === 0 ? (
                <p className="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-500">
                  No graded commit-reveal windows found on topic {seller.hcsTopicId} yet.
                </p>
              ) : (
                seller.history.map((h) => {
                  const isWin = h.verdict === "WIN";
                  const isCheat =
                    h.verdict === "CHEATER_BACKDATED" ||
                    h.verdict === "CHEATER_TAMPERED" ||
                    h.verdict === "AUTO_LOSS_NO_REVEAL";

                  return (
                    <div
                      key={`${h.windowId}-${h.commitSequenceNumber}`}
                      className={`rounded-xl border p-3.5 text-xs ${
                        isCheat
                          ? "border-rose-500/40 bg-rose-950/20"
                          : isWin
                            ? "border-emerald-500/35 bg-emerald-950/15"
                            : "border-slate-800 bg-slate-900/50"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] text-slate-300">
                          {h.windowId}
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
                          Uniswap {h.pair}: ${h.startPriceUsd.toFixed(4)} → $
                          {h.endPriceUsd?.toFixed(4) ?? "pending"} | Pred:{" "}
                          <span className="text-slate-200">
                            {h.predictedDirection ?? "HIDDEN"}
                          </span>
                        </div>
                      )}

                      <div className="mt-2.5 flex items-center justify-between border-t border-slate-800/70 pt-2 font-mono text-[11px] text-slate-500">
                        <span>
                          HCS Commit #{h.commitSequenceNumber} · Reveal{" "}
                          {h.revealSequenceNumber !== null ? `#${h.revealSequenceNumber}` : "NONE"}
                        </span>
                        <a
                          href={h.hashScanTopicUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-purple-300 hover:underline"
                        >
                          Verify on HashScan <ExternalLink className="h-3 w-3" />
                        </a>
                      </div>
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
