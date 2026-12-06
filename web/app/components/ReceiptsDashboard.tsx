"use client";

import React, { useCallback, useEffect, useState } from "react";
import { ArrowRight, Fingerprint, LockKeyhole, ReceiptText } from "lucide-react";
import SwapExecutionReceipt from "./SwapExecutionReceipt";
import type {
  AgentTaskOperation,
  AgentTaskRecord,
  AgentTaskStatus,
  BuyerStep,
  ChatPolicyContext,
  ChatTurn,
  MarketplaceState,
} from "./types";

async function fetchDashboardSnapshot(BACKEND_URL: string): Promise<{
  market: MarketplaceState;
  tasks: AgentTaskRecord[];
}> {
  const signal = AbortSignal.timeout(20_000);
  const [mktRes, tasksRes] = await Promise.all([
    fetch(`${BACKEND_URL}/api/marketplace`, { cache: "no-store", signal }),
    fetch(`${BACKEND_URL}/api/tasks`, { cache: "no-store", signal }),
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

function snapshotError(error: unknown, gateway: string) {
  if (error instanceof Error && error.name === "TimeoutError") {
    return "The gateway did not return balances and seller evidence within 20 seconds. Check the backend terminal for network errors, then retry.";
  }
  if (error instanceof TypeError) {
    return `Cannot reach the gateway at ${gateway}. Check that the backend is running, then retry.`;
  }
  return error instanceof Error ? error.message : "Failed to load gateway data.";
}

function defaultTradePrompt(pair: ChatPolicyContext["pair"]) {
  const venue = pair === "ETH/USDC" ? "Uniswap on Base Sepolia" : "SaucerSwap on Hedera Testnet";
  return `Find the highest-scoring eligible ${pair} seller using verified forecasts. Pay up to 0.05 HBAR for one signal, then follow its direction with one testnet swap on ${venue} within my spending policy. Show the payment and swap receipts, or explain why the trade stopped.`;
}

export default function ReceiptsDashboard({ gateway: BACKEND_URL, pair, onPairChange }: {
  gateway: string;
  pair: ChatPolicyContext["pair"];
  onPairChange: (pair: ChatPolicyContext["pair"]) => void;
}) {
  const [market, setMarket] = useState<MarketplaceState | null>(null);
  const [tasks, setTasks] = useState<AgentTaskRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [policy, setPolicy] = useState<Omit<ChatPolicyContext, "pair">>({
    venuePreference: "AUTO",
    minVerifiedWinRate: 40,
    tradeAmount: 0.1,
    humanApprovalThreshold: 2,
    maxTradeCap: 5,
  });

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [pipelineSteps, setPipelineSteps] = useState<BuyerStep[]>([]);
  const [pipelineStatus, setPipelineStatus] = useState<AgentTaskStatus | undefined>(
    undefined
  );

  const refreshAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const snap = await fetchDashboardSnapshot(BACKEND_URL);
      setError(null);
      setMarket(snap.market);
      setTasks(snap.tasks);
    } catch (err) {
      setError(snapshotError(err, BACKEND_URL));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [BACKEND_URL]);

  useEffect(() => {
    let active = true;
    fetchDashboardSnapshot(BACKEND_URL)
      .then((snap) => {
        if (!active) return;
        setError(null);
        setMarket(snap.market);
        setTasks(snap.tasks);
      })
      .catch((err) => {
        if (!active) return;
        setError(snapshotError(err, BACKEND_URL));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [BACKEND_URL]);

  const dispatchCommand = useCallback(
    async (params: {
      message: string;
      actionHint?: AgentTaskOperation;
      contextOverrides?: Partial<ChatPolicyContext & { humanApproved?: boolean }>;
    }) => {
      if (isRunning) return;

      const mergedContext = {
        ...policy,
        pair,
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
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            message: params.message,
            ...(params.actionHint ? { actionHint: params.actionHint } : {}),
            context: mergedContext,
          }),
        });

        if (!res.ok || !res.body) {
          const detail = await res.json().catch(() => null) as { error?: string } | null;
          throw new Error(detail?.error || `Agent stream HTTP ${res.status}`);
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
          throw new Error("Gateway stream ended before a decision receipt arrived. Inspect decision history before retrying.");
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
    [isRunning, policy, pair, refreshAll, BACKEND_URL]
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

  const latest = turns.at(-1);
  const task = latest?.task;
  const unit = pair === "ETH/USDC" ? "USDC" : "HBAR";
  const busy = isRunning || loading || refreshing;
  const [customPrompt, setCustomPrompt] = useState<string | null>(null);
  const prompt = customPrompt ?? defaultTradePrompt(pair);
  return <div className="desk-content">
    <div className="desk-page-title"><div className="desk-overline"><span/> Testnet operator</div><h1>DeFi agent<em>.</em></h1><p>Set the research and trade limits for this gateway’s signing accounts.</p></div>
    {(loading || refreshing) && <p role="status" className="desk-notice">Loading gateway balances and seller evidence…</p>}
    {error && <p role="alert" className="desk-notice">{error} <button onClick={refreshAll} disabled={refreshing}>Retry</button></p>}
    <div className="desk-settings">
      <section className="desk-block"><div className="desk-heading"><div><LockKeyhole/><h2>Spending policy</h2></div></div>
        <form className="desk-form" onSubmit={e=>{e.preventDefault();void dispatchCommand({
          message:prompt.trim(),
          ...(customPrompt === null ? {actionHint:"BUYER_TRADE"} : {}),
        });}}>
          <label>Ask the agent<textarea required maxLength={1500} rows={4} disabled={busy} value={prompt} onChange={e=>setCustomPrompt(e.target.value)} className="mt-2 block w-full rounded border border-stone-300 bg-white p-3"/></label>
          {customPrompt !== null && <button type="button" disabled={busy} onClick={()=>setCustomPrompt(null)}>Reset to trade prompt</button>}
          <label>Market<select disabled={busy} value={pair} onChange={e=>onPairChange(e.target.value as ChatPolicyContext["pair"])}><option>ETH/USDC</option><option>HBAR/SAUCE</option></select></label>
          <label>Trade budget ({unit})<input type="number" min="0.01" max={policy.maxTradeCap} step="0.01" required disabled={busy} value={policy.tradeAmount || ""} onChange={e=>setPolicy({...policy,tradeAmount:Number(e.target.value)})}/></label>
          <label>Minimum directional accuracy (%)<input type="number" min="0" max="100" required disabled={busy} value={policy.minVerifiedWinRate} onChange={e=>setPolicy({...policy,minVerifiedWinRate:Number(e.target.value)})}/></label>
          <label>Require approval above ({unit})<input type="number" min="0" max={policy.maxTradeCap} step="0.01" required disabled={busy} value={policy.humanApprovalThreshold} onChange={e=>setPolicy({...policy,humanApprovalThreshold:Number(e.target.value)})}/></label>
          <p>Testnet demo defaults to a 40% minimum and a 0.1 {unit} budget. Signal purchase limit: 0.05 HBAR.</p>
          <button disabled={busy || !!error || !prompt.trim()}>Send mandate <ArrowRight size={16}/></button>
        </form></section>
      <section className="desk-block"><div className="desk-heading"><div><Fingerprint/><h2>Gateway accounts</h2></div></div><div className="desk-form"><label>Hedera Testnet</label><p>{market?.wallets?.hederaTestnet?.accountId ?? (loading ? "Loading…" : "Unavailable")}<br/>{market?.wallets?.hederaTestnet && market.wallets.hederaTestnet.hbarFormatted+" HBAR"}</p><label>Base Sepolia</label><p>{market?.wallets?.baseSepolia?.address ?? (loading ? "Loading…" : "Unavailable")}<br/>{market?.wallets?.baseSepolia && market.wallets.baseSepolia.usdcFormatted+" USDC"}</p>
        <button disabled={busy || !!error} onClick={()=>void dispatchCommand({message:"Run a graded round for this mandate.",actionHint:"RUN_GRADED_ROUND"})}>Collect a forecast round</button>
        <details><summary>Protocol tools</summary><button disabled={busy} onClick={()=>void dispatchCommand({message:"Audit published seller evidence.",actionHint:"AUDIT_MARKETPLACE"})}>Audit providers</button><button disabled={busy} onClick={()=>void dispatchCommand({message:"Run the adversarial backdating test.",actionHint:"SIMULATE_CHEATER"})}>Run backdating test</button></details></div></section>
    </div>
    <section className="desk-block"><div className="desk-heading"><div><ReceiptText/><h2>Decision receipt</h2></div></div>
      <div className="desk-form" aria-live="polite"><strong>{pipelineStatus?.replaceAll("_"," ") || "Awaiting a mandate"}</strong>
      {latest && <p>{latest.content}</p>}{latest && task?.status==="NEEDS_HUMAN_APPROVAL" && task.humanApprovalParams && <><button disabled={busy} onClick={()=>handleApproveTask(task)}>Authorize research and trade</button><button disabled={busy} onClick={()=>handleRejectApproval(latest.id)}>Decline</button></>}
      {task && <SwapExecutionReceipt task={task}/>}
      {pipelineSteps.map((step,i)=><p key={i}>{step.detail} {step.txUrl && <a href={step.txUrl} target="_blank" rel="noreferrer">View evidence ↗</a>}</p>)}</div></section>
    <section className="desk-block"><div className="desk-heading"><h2>Previous decisions</h2></div>{tasks.map(t=><details className="desk-event" key={t.taskId}><summary>{t.operation.replaceAll("_"," ")} · {new Date(t.updatedAtIso).toLocaleString()}</summary><p>{t.summary}</p><SwapExecutionReceipt task={t}/></details>)}</section>
  </div>;
}
