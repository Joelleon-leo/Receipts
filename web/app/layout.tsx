import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Receipts — Verifiable AI Signal Marketplace & DeFi Agent",
  description:
    "Cryptographically pre-committed trading signals on Hedera HCS, paid via Blocky402 x402, discovered on ENSv2, graded by Uniswap, and executed by a Groq DeFi agent.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark h-full antialiased">
      <body className="min-h-full bg-[#060911] text-slate-100 flex flex-col selection:bg-emerald-500/30 selection:text-emerald-200">
        {children}
      </body>
    </html>
  );
}
