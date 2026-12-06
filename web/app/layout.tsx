import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Receipts | Signal research desk",
  description:
    "Evaluate signal providers, inspect verifiable forecasts, and manage your research workspace.",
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
