"use client";

import React, { useCallback, useEffect, useState } from "react";
import { motion } from "framer-motion";
import {
  AlertTriangle,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import AgentChatWorkspace from "./AgentChatWorkspace";
import AuditDrawer from "./AuditDrawer";
import MarketplaceAndTasksPanel from "./MarketplaceAndTasksPanel";
import ProtocolPipeline from "./ProtocolPipeline";
import type {
  AgentTaskOperation,
  AgentTaskRecord,
  AgentTaskStatus,
  BuyerStep,
  ChatPolicyContext,
  ChatTurn,
  MarketplaceState,
  SellerRow,
} from "./types";

const BACKEND_URL =
  process.env.NEXT_PUBLIC_BACKEND_URL?.replace(/\/+$/, "") || "http://localhost:3001";

const WELCOME_TURN: ChatTurn = {
  id: "welcome-turn",
  role: "assistant",
  timestampIso: new Date().toISOString(),
  content:
    "Connected to Receipts verifiable rails. Pick a Suggested Operation below or ask me to audit Sepolia ENSv2 records, trap FakeAlpha on Hedera HCS, or pay via Blocky402 x402 and execute guarded swaps on SaucerSwap & Uniswap.",
};

async function fetchDashboardSnapshot(): Promise<{
  market: MarketplaceState;
  tasks: AgentTaskRecord[];
}> {
  const [mktRes, tasksRes] = await Promise.all([
    fetch(`${BACKEND_URL}/api/marketplace`, { cache: "no-store" }),
    fetch(`${BACKEND_URL}/api/tasks`, { cache: "no-store" }),
  ]);

  const mktData = (await mktRes.json()) as MarketplaceState & { error?: string };
  if (!mktRes.ok || !mktData.ok) {
    throw new Error(mktData.error || `Marketplace returned HTTP ${mktRes.status}`);
  }

  const tasksData = (await tasksRes.json()) as {
    ok: boolean;
    tasks?: AgentTaskRecord[];
  };
  return {
    market: mktData,
    tasks: tasksData.ok && tasksData.tasks ? tasksData.tasks : [],
  };
}

export default function ReceiptsDashboard() {
  const [market, setMarket] = useState<MarketplaceState | null>(null);
  const [tasks, setTasks] = useState<AgentTaskRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedAuditSeller, setSelectedAuditSeller] = useState<SellerRow | null>(null);

  const [policy, setPolicy] = useState<ChatPolicyContext>({
    pair: "HBAR/SAUCE",
    venuePreference: "AUTO",
    minVerifiedWinRate: 65,
    tradeAmount: 1,
    humanApprovalThreshold: 2,
    maxTradeCap: 5,
  });

  const [turns, setTurns] = useState<ChatTurn[]>([WELCOME_TURN]);
  const [isRunning, setIsRunning] = useState(false);
  const [pipelineSteps, setPipelineSteps] = useState<BuyerStep[]>([]);
  const [pipelineStatus, setPipelineStatus] = useState<AgentTaskStatus | undefined>(
    undefined
  );

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const snap = await fetchDashboardSnapshot();
      setError(null);
      setMarket(snap.market);
      setTasks(snap.tasks);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reach Receipts backend");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetchDashboardSnapshot()
      .then((snap) => {
        if (!active) return;
        setError(null);
        setMarket(snap.market);
        setTasks(snap.tasks);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : "Failed to reach Receipts backend");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const dispatchCommand = useCallback(
    async (params: {
      message: string;
      actionHint?: AgentTaskOperation;
      contextOverrides?: Partial<ChatPolicyContext & { humanApproved?: boolean }>;
    }) => {
      if (isRunning) return;

      const mergedContext = {
        ...policy,
        ...(params.contextOverrides ?? {}),
      };

      const userTurn: ChatTurn = {
        id: `user-${Date.now()}`,
        role: "user",
        content: params.message,
        timestampIso: new Date().toISOString(),
        ...(params.actionHint ? { operation: params.actionHint } : {}),
      };
      const assistantId = `assistant-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
      const placeholderTurn: ChatTurn = {
        id: assistantId,
        role: "assistant",
        content: "Dispatching real onchain workflow...",
        timestampIso: new Date().toISOString(),
        isStreaming: true,
        steps: [],
      };

      setTurns((prev) => [...prev, userTurn, placeholderTurn]);
      setIsRunning(true);
      setPipelineSteps([]);
      setPipelineStatus("RUNNING");

      try {
        const res = await fetch(`${BACKEND_URL}/api/agent/chat/stream`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: params.message,
            ...(params.actionHint ? { actionHint: params.actionHint } : {}),
            context: mergedContext,
          }),
        });

        if (!res.ok || !res.body) {
          throw new Error(`Agent stream HTTP ${res.status}`);
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        const liveSteps: BuyerStep[] = [];
        let finalTask: AgentTaskRecord | undefined;
        let finalReply: string | undefined;

        const processFrame = (frame: string) => {
          const lines = frame.split(/\r?\n/);
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of lines) {
            if (line.startsWith("event:")) {
              eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).trim());
            }
          }
          if (dataLines.length === 0) return;

          const payload = JSON.parse(dataLines.join("\n"));
          if (eventName === "step") {
            const st = payload as BuyerStep;
            liveSteps.push(st);
            setPipelineSteps([...liveSteps]);
            setTurns((prev) =>
              prev.map((t) =>
                t.id === assistantId
                  ? { ...t, content: st.detail, steps: [...liveSteps] }
                  : t
              )
            );
          } else if (eventName === "result") {
            const outcome = payload as {
              ok: boolean;
              task: AgentTaskRecord;
              reply: string;
            };
            finalTask = outcome.task;
            finalReply = outcome.reply;
          } else if (eventName === "error") {
            throw new Error((payload as { error?: string }).error || "Stream failed");
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            const parts = buffer.split(/\r?\n\r?\n/);
            buffer = parts.pop() ?? "";
            for (const part of parts) {
              if (part.trim()) processFrame(part);
            }
          }
          if (done) {
            if (buffer.trim()) processFrame(buffer);
            break;
          }
        }

        if (finalTask) {
          setPipelineStatus(finalTask.status);
          setPipelineSteps(finalTask.steps.length > 0 ? finalTask.steps : liveSteps);
        } else {
          setPipelineStatus("COMPLETED");
        }

        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantId
              ? {
                  ...t,
                  isStreaming: false,
                  content: finalReply || finalTask?.summary || "Operation finished.",
                  steps: finalTask?.steps.length ? finalTask.steps : liveSteps,
                  ...(finalTask ? { task: finalTask } : {}),
                }
              : t
          )
        );

        await refreshAll();
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Agent execution error";
        setPipelineStatus("FAILED");
        setTurns((prev) =>
          prev.map((t) =>
            t.id === assistantId
              ? { ...t, isStreaming: false, error: msg, content: msg }
              : t
          )
        );
      } finally {
        setIsRunning(false);
      }
    },
    [isRunning, policy, refreshAll]
  );

  const handleApproveTask = useCallback(
    (task: AgentTaskRecord) => {
      if (!task.humanApprovalParams) return;
      void dispatchCommand({
        message: `Owner approved ${task.humanApprovalParams.tradeAmount} ${task.humanApprovalParams.pair === "ETH/USDC" ? "USDC" : "HBAR"} swap. Execute trade and log final proof to HCS.`,
        actionHint: "BUYER_TRADE",
        contextOverrides: {
          ...task.humanApprovalParams,
          humanApproved: true,
        },
      });
    },
    [dispatchCommand]
  );

  const handleRejectApproval = useCallback((turnId: string) => {
    setPipelineStatus("REJECTED_BY_GUARDRAIL");
    setTurns((prev) => [
      ...prev.map((t) =>
        t.id === turnId && t.task
          ? {
              ...t,
              task: { ...t.task, status: "REJECTED_BY_GUARDRAIL" as const },
            }
          : t
      ),
      {
        id: `rejected-${Date.now()}`,
        role: "assistant",
        timestampIso: new Date().toISOString(),
        content: "Owner rejected the trade above threshold. Capital remained untouched.",
      },
    ]);
  }, []);

  const handleReplayTask = useCallback(
    (task: AgentTaskRecord) => {
      void dispatchCommand({
        message: task.prompt,
        actionHint: task.operation,
        contextOverrides: {
          ...(task.pair ? { pair: task.pair } : {}),
          ...(task.tradeAmount ? { tradeAmount: task.tradeAmount } : {}),
          ...(task.venuePreference ? { venuePreference: task.venuePreference } : {}),
          humanApproved: true,
        },
      });
    },
    [dispatchCommand]
  );

  return (
    <div className="relative min-h-screen bg-tech-grid text-slate-100">
      <div className="mx-auto max-w-[1440px] px-4 py-5 sm:px-6 lg:px-8 space-y-4">
        {/* Top Command Header */}
        <motion.header
          initial={{ opacity: 0, y: -8 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col gap-3 rounded-2xl border border-slate-800/80 bg-[#0b101b]/90 px-5 py-4 backdrop-blur-md lg:flex-row lg:items-center lg:justify-between"
        >
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/15 shadow-[0_0_25px_rgba(16,185,129,0.2)]">
              <ShieldCheck className="h-5 w-5 text-emerald-400" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight text-white sm:text-xl">
                  Receipts
                </h1>
                <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-emerald-300">
                  Verifiable Agentic Markets
                </span>
                <span className="rounded-full border border-slate-700 bg-slate-900 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                  Live Testnets
                </span>
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                Pre-committed Hedera HCS predictions · Uniswap oracle grading · Sepolia ENSv2 pruning · Blocky402 x402 · Guarded SaucerSwap &amp; Uniswap execution
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {market && (
              <>
                <a
                  href={market.hashScanTopicUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-purple-500/35 bg-purple-500/10 px-3 py-1.5 font-mono text-[11px] text-purple-200 transition hover:border-purple-400/70"
                >
                  <span>HCS {market.hcsTopicId}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
                <a
                  href={market.parentEnsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/35 bg-sky-500/10 px-3 py-1.5 font-mono text-[11px] text-sky-200 transition hover:border-sky-400/70"
                >
                  <span>{market.parentEns}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              </>
            )}
            <button
              onClick={() => void refreshAll()}
              disabled={refreshing}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-slate-200 transition hover:border-slate-500 hover:text-white disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span>Sync</span>
            </button>
          </div>
        </motion.header>

        {/* Backend Alert Banner */}
        {error && (
          <div className="flex items-center gap-3 rounded-xl border border-rose-500/40 bg-rose-950/35 px-4 py-3 text-xs text-rose-200">
            <AlertTriangle className="h-4 w-4 shrink-0 text-rose-400" />
            <span>
              Backend connection error: <strong>{error}</strong> — verify{" "}
              <code className="font-mono text-rose-100">{BACKEND_URL}</code> is running.
            </span>
          </div>
        )}

        {/* Animated Live 6-Stage Pipeline Bar */}
        <ProtocolPipeline
          steps={pipelineSteps}
          isRunning={isRunning}
          status={pipelineStatus}
        />

        {/* Split Control Room: Verified ENSv2 Sellers + Tasks History (5 cols) | Conversational Buyer Agent (7 cols) */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <MarketplaceAndTasksPanel
            sellers={market?.sellers ?? []}
            tasks={tasks}
            loading={loading}
            onInspectSeller={setSelectedAuditSeller}
            onReplayTask={handleReplayTask}
          />

          <AgentChatWorkspace
            turns={turns}
            isRunning={isRunning}
            policy={policy}
            onChangePolicy={setPolicy}
            onDispatchCommand={dispatchCommand}
            onApproveTask={handleApproveTask}
            onRejectApproval={handleRejectApproval}
          />
        </div>
      </div>

      {/* Cryptographic HCS Receipt Drawer */}
      <AuditDrawer
        seller={selectedAuditSeller}
        onClose={() => setSelectedAuditSeller(null)}
      />
    </div>
  );
}
