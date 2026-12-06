"use client";

import React from "react";
import { Wallet } from "lucide-react";
import type { WalletBalancesSnapshot } from "./types";

interface WalletBalanceStripProps {
  wallets?: WalletBalancesSnapshot;
  loading?: boolean;
}

function shortAddr(addr: string): string {
  if (addr.length <= 12) return addr;
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export default function WalletBalanceStrip({ wallets, loading }: WalletBalanceStripProps) {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
      {/* Base Sepolia EVM Wallet */}
      <div className="rounded-xl border border-slate-800/90 bg-[#080d19]/90 px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Wallet className="h-3.5 w-3.5 text-sky-400" />
            <span>Base Sepolia</span>
            <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
              EVM Testnet
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            {wallets?.baseSepolia ? shortAddr(wallets.baseSepolia.address) : loading ? "Loading..." : "Not loaded"}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-xs">
          <div>
            <span className="text-slate-500">ETH </span>
            <span className="font-semibold text-slate-100">
              {wallets?.baseSepolia?.ethFormatted ?? "—"}
            </span>
          </div>
          <div>
            <span className="text-slate-500">USDC </span>
            <span className="font-semibold text-emerald-300">
              {wallets?.baseSepolia?.usdcFormatted ?? "—"}
            </span>
          </div>
          <div>
            <span className="text-slate-500">WETH </span>
            <span className="font-semibold text-sky-300">
              {wallets?.baseSepolia?.wethFormatted ?? "—"}
            </span>
          </div>
        </div>
      </div>

      {/* Hedera Testnet Account (explicitly distinct) */}
      <div className="rounded-xl border border-slate-800/90 bg-[#080d19]/90 px-3.5 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
            <Wallet className="h-3.5 w-3.5 text-emerald-400" />
            <span>Hedera Testnet</span>
            <span className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 font-mono text-[9px] text-slate-400">
              Separate Account
            </span>
          </div>
          <span className="font-mono text-[10px] text-slate-400">
            {wallets?.hederaTestnet?.accountId ?? (loading ? "Loading..." : "Not loaded")}
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-xs">
          <div>
            <span className="text-slate-500">HBAR </span>
            <span className="font-semibold text-slate-100">
              {wallets?.hederaTestnet?.hbarFormatted ?? "—"}
            </span>
          </div>
          <div>
            <span className="text-slate-500">SAUCE </span>
            <span className="font-semibold text-emerald-300">
              {wallets?.hederaTestnet?.sauceFormatted ?? "—"}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
