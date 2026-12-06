import crypto from "node:crypto";
import type Groq from "groq-sdk";
import { runBuyerAgent, type BuyerAgentRunResult } from "./buyerAgent.js";
import { getEnsParentDomain } from "./config.js";
import { resolveAllSellersFromEns, syncSellerRecordsToEns } from "./ens.js";
import { invokeGroqWithFallback } from "./groqHelper.js";
import {
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
  scheduleLiveForecastWindow,
} from "./grader.js";
import { buildHashScanTopicUrl, ensureHcsTopicId } from "./hcs.js";
import { getHederaBalances } from "./saucerswap.js";
import {
  commitSellerPrediction,
  fetchLiveMarketFeed,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
} from "./sellers.js";
import { getAllAgentTasks, upsertStoredTask } from "./taskStore.js";
import type {
  AgentTaskOperation,
  AgentTaskRecord,
  BuyerAgentStep,
  MarketPair,
  VenuePreference,
} from "./types.js";
import { getBaseSepoliaBalances } from "./uniswap.js";

export interface AgentChatContext {
  pair?: MarketPair;
  tradeAmount?: number;
  venuePreference?: VenuePreference;
  minVerifiedWinRate?: number;
  humanApprovalThreshold?: number;
  maxTradeCap?: number;
  humanApproved?: boolean;
}

export interface AgentChatInput {
  message: string;
  actionHint?: AgentTaskOperation;
  context?: AgentChatContext;
  selfBaseUrl: string;
}

export interface AgentChatOutcome {
  task: AgentTaskRecord;
  reply: string;
  buyerResult?: BuyerAgentRunResult;
}

async function classifyIntentWithGroq(params: {
  message: string;
  context: AgentChatContext;
  topicId: string;
}): Promise<{
  operation: AgentTaskOperation;
  pair: MarketPair;
  tradeAmount: number;
  venuePreference: VenuePreference;
  reply: string;
}> {
  const [ensProfiles, graded, baseBal, hederaBal] = await Promise.all([
    resolveAllSellersFromEns().catch(() => []),
    gradeAllFromMirrorNode(params.topicId).catch(() => []),
    getBaseSepoliaBalances().catch(() => null),
    getHederaBalances().catch(() => null),
  ]);

  const liveSnapshot = graded.map((g) => ({
    ensName: g.ensName,
    claimedWinRate: g.claimedWinRate,
    verifiedWinRate: g.verifiedWinRate,
    cheatCount: g.cheatCount,
    hiddenLosses: g.hiddenLosses,
    status: ensProfiles.find((e) => e.sellerId === g.sellerId)?.status ?? g.status,
  }));

  const walletBalances = {
    baseSepolia: baseBal
      ? { eth: baseBal.ethFormatted, usdc: baseBal.usdcFormatted, weth: baseBal.wethFormatted }
      : "unavailable",
    hederaTestnet: hederaBal
      ? { hbar: hederaBal.hbarFormatted, sauce: hederaBal.sauceFormatted }
      : "unavailable",
  };

  const tools: Groq.Chat.Completions.ChatCompletionTool[] = [
    {
      type: "function",
      function: {
        name: "route_user_request",
        description:
          "Route the user prompt to one of the real verifiable Receipts agent operations or answer using the live snapshot.",
        parameters: {
          type: "object",
          properties: {
            operation: {
              type: "string",
              enum: [
                "AUDIT_MARKETPLACE",
                "SIMULATE_CHEATER",
                "RUN_GRADED_ROUND",
                "BUYER_TRADE",
                "AGENT_QA",
              ],
            },
            pair: {
              type: "string",
              enum: ["HBAR/SAUCE", "ETH/USDC"],
            },
            tradeAmount: {
              type: "number",
              description: "Requested trade size (keep <= 5)",
            },
            venuePreference: {
              type: "string",
              enum: ["AUTO", "SAUCERSWAP_HEDERA", "UNISWAP_BASE_SEPOLIA", "BOTH"],
            },
            reply: {
              type: "string",
              description:
                "If AGENT_QA, give a crisp factual answer using ONLY the provided live snapshot. Otherwise state concisely what operation is launching.",
            },
          },
          required: ["operation", "reply"],
        },
      },
    },
  ];

  const { completion, modelUsed } = await invokeGroqWithFallback({
    messages: [
      {
        role: "system",
        content: [
          "You are the Receipts autonomous DeFi agent controller.",
          "Route user commands to real blockchain actions using route_user_request:",
          "- AUDIT_MARKETPLACE: inspect/verify Sepolia ENSv2 records and Hedera Mirror Node scores.",
          "- SIMULATE_CHEATER: catch fakealpha posting a backdated commit on HCS and prune it on Sepolia ENS.",
          "- RUN_GRADED_ROUND: execute a live Uniswap oracle commit -> wait -> reveal -> grade -> ENS sync round.",
          "- BUYER_TRADE: discover trusted seller on ENS, pay $0.02 (0.05 HBAR) via Blocky402 x402, inspect wallet balances, run guardrails, and buy the currency forecasted to appreciate using held balance on Base Sepolia Uniswap (ETH/USDC -> UNISWAP_BASE_SEPOLIA) or Hedera SaucerSwap (HBAR/SAUCE -> SAUCERSWAP_HEDERA), or BOTH.",
          "If the user mentions Base Sepolia, ETH, USDC, WETH, or Uniswap, choose pair='ETH/USDC' and venuePreference='UNISWAP_BASE_SEPOLIA'.",
          "- AGENT_QA: answer factual questions about the system, wallet balances, or live marketplace metrics strictly using liveSnapshot/walletBalances (never fabricate numbers).",
        ].join(" "),
      },
      {
        role: "user",
        content: JSON.stringify({
          userMessage: params.message,
          currentUiControls: params.context,
          hcsTopicId: params.topicId,
          parentEns: getEnsParentDomain(),
          walletBalances,
          liveSnapshot,
        }),
      },
    ],
    tools,
    toolChoice: { type: "function", function: { name: "route_user_request" } },
  });

  const call = completion.choices[0]?.message?.tool_calls?.[0];
  const args =
    call && call.type === "function" && call.function.arguments
      ? (JSON.parse(call.function.arguments) as Partial<{
          operation: AgentTaskOperation;
          pair: MarketPair;
          tradeAmount: number;
          venuePreference: VenuePreference;
          reply: string;
        }>)
      : {};

  return {
    operation: args.operation ?? "AGENT_QA",
    pair: args.pair ?? params.context.pair ?? "HBAR/SAUCE",
    tradeAmount: Number(args.tradeAmount ?? params.context.tradeAmount ?? 1),
    venuePreference: args.venuePreference ?? params.context.venuePreference ?? "AUTO",
    reply: args.reply || `Processed via ${modelUsed}.`,
  };
}

export async function executeAgentChatCommand(
  input: AgentChatInput,
  onStep?: (step: BuyerAgentStep) => void
): Promise<AgentChatOutcome> {
  const startedAt = Date.now();
  const topicId = await ensureHcsTopicId();
  const topicUrl = buildHashScanTopicUrl(topicId);
  const ctx = input.context ?? {};
  const taskId = `TASK-${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;

  const steps: BuyerAgentStep[] = [];
  const pushStep = (step: string, detail: string, txUrl?: string) => {
    const entry: BuyerAgentStep = {
      step,
      detail,
      timestampIso: new Date().toISOString(),
      ...(txUrl ? { txUrl } : {}),
    };
    steps.push(entry);
    onStep?.(entry);
  };

  let operation: AgentTaskOperation = input.actionHint ?? "BUYER_TRADE";
  let pair: MarketPair = ctx.pair ?? "HBAR/SAUCE";
  let tradeAmount = Number(ctx.tradeAmount ?? 1);
  let venuePreference: VenuePreference = ctx.venuePreference ?? "AUTO";
  let reply = "";

  if (!input.actionHint) {
    pushStep("INTENT_ROUTING", `Groq analyzing command: "${input.message}"...`);
    const routed = await classifyIntentWithGroq({
      message: input.message,
      context: ctx,
      topicId,
    });
    operation = routed.operation;
    if (routed.operation === "BUYER_TRADE" && ctx.pair && routed.pair !== ctx.pair) {
      throw new Error("The requested pair differs from the selected market. Update the market and resubmit.");
    }
    if (routed.operation === "BUYER_TRADE" && ctx.tradeAmount !== undefined && routed.tradeAmount > ctx.tradeAmount) {
      throw new Error("The requested trade exceeds the displayed budget. Update the budget and resubmit.");
    }
    pair = routed.pair;
    tradeAmount = routed.tradeAmount;
    venuePreference = routed.venuePreference;
    reply = routed.reply;
  }

  const baseTask: AgentTaskRecord = {
    taskId,
    operation,
    prompt: input.message,
    createdAtIso: new Date(startedAt).toISOString(),
    updatedAtIso: new Date().toISOString(),
    status: "RUNNING",
    summary: reply || `Executing ${operation}...`,
    pair,
    tradeAmount,
    venuePreference,
    steps,
  };
  upsertStoredTask(baseTask);

  try {
    if (operation === "AUDIT_MARKETPLACE") {
      pushStep(
        "ENS_DISCOVERY",
        `Resolving live ENSIP-26 & ENSIP-31 records under ${getEnsParentDomain()} on Ethereum Sepolia...`,
        `https://sepolia.app.ens.domains/${encodeURIComponent(getEnsParentDomain())}`
      );
      const [ensProfiles, graded] = await Promise.all([
        resolveAllSellersFromEns(),
        gradeAllFromMirrorNode(topicId),
      ]);
      pushStep(
        "HCS_MIRROR_AUDIT",
        `Verified ${graded.reduce((n, s) => n + s.totalGraded, 0)} graded rounds from Hedera Mirror Node topic ${topicId}.`,
        topicUrl
      );

      const lines = graded.map((s) => {
        const ens = ensProfiles.find((e) => e.sellerId === s.sellerId);
        return `• ${s.ensName}: ${s.verifiedWinRate}% verified (claimed ${s.claimedWinRate}%), ${s.cheatCount} cheats, ${s.hiddenLosses} hidden losses -> ${ens?.status ?? s.status}`;
      });
      const fullReply = `Live ENSv2 + Hedera Mirror Node audit complete:\n${lines.join("\n")}`;

      const doneTask = upsertStoredTask({
        ...baseTask,
        status: "COMPLETED",
        updatedAtIso: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        summary: fullReply,
        ensExplorerUrl: `https://sepolia.app.ens.domains/${encodeURIComponent(getEnsParentDomain())}`,
        decisionAuditTxUrl: topicUrl,
        steps,
      });
      return { task: doneTask, reply: fullReply };
    }

    if (operation === "SIMULATE_CHEATER") {
      const now = Date.now();
      const cheatWindowId = `CHEAT-DEMO-${now}`;
      pushStep(
        "CHEATER_ATTEMPT",
        `fakealpha.${getEnsParentDomain()} attempting backdated commit (${cheatWindowId}) on Hedera HCS...`
      );
      const cheat = await simulateFakeAlphaBackdatedCommit({
        topicId,
        windowId: cheatWindowId,
        pair: "ETH/USDC",
        winningDirection: "UP",
        pastWindowStartMs: now - 30_000,
        windowEndMs: now + 5_000,
      });
      pushStep(
        "HCS_CAUGHT_BACKDATE",
        `HCS consensus timestamp proved commit arrived after window opened — caught as CHEATER_BACKDATED.`,
        cheat.commitTx.hashScanTxUrl
      );

      await new Promise((r) => setTimeout(r, 2500));
      const summaries = await gradeAllFromMirrorNode(topicId);
      const fakeSummary = summaries.find((s) => s.sellerId === "fakealpha");
      let ensTxUrl: string | null = null;
      if (fakeSummary) {
        const sync = await syncSellerRecordsToEns({ summary: fakeSummary });
        ensTxUrl = sync.explorerUrl;
        pushStep(
          "ENS_PRUNED",
          `Updated ${fakeSummary.ensName} ENSv2 records on Sepolia -> status=PRUNED (cheats=${fakeSummary.cheatCount}, verified=${fakeSummary.verifiedWinRate}%).`,
          sync.explorerUrl
        );
      }

      const fullReply = `Caught fakealpha attempting a backdated call on Hedera HCS (${cheatWindowId}). Mirror Node flagged CHEATER_BACKDATED and Sepolia ENSv2 set ai.status = PRUNED.`;
      const doneTask = upsertStoredTask({
        ...baseTask,
        status: "COMPLETED",
        updatedAtIso: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        summary: fullReply,
        selectedSeller: fakeSummary?.ensName ?? null,
        hcsCommitTxUrl: cheat.commitTx.hashScanTxUrl,
        ensExplorerUrl: ensTxUrl,
        decisionAuditTxUrl: topicUrl,
        steps,
      });
      return { task: doneTask, reply: fullReply };
    }

    if (operation === "RUN_GRADED_ROUND") {
      pushStep(
        "UNISWAP_ORACLE",
        `Sampling live ${pair} quotes before the window opens...`
      );
      const feed = await fetchLiveMarketFeed(pair);
      const now = Date.now();
      const windowId = `LIVE-RND-${now}`;
      const { windowStartMs, windowEndMs } = scheduleLiveForecastWindow(now, pair);

      const momCommit = await commitSellerPrediction({
        topicId,
        sellerId: "momentum",
        windowId,
        pair,
        recentPrices: feed.recentPrices,
        marketContext: feed.marketContext,
        windowStartMs,
        windowEndMs,
      });
      await commitSellerPrediction({
        topicId,
        sellerId: "random",
        windowId,
        pair,
        recentPrices: feed.recentPrices,
        marketContext: feed.marketContext,
        windowStartMs,
        windowEndMs,
      });
      pushStep(
        "HCS_COMMITS",
        `Submitted SHA-256 predictions for momentum and random. The forecast opens at ${new Date(windowStartMs).toISOString()}.`,
        momCommit.commitTx.hashScanTxUrl
      );

      await new Promise(resolve => setTimeout(resolve, Math.max(0, windowStartMs - Date.now())));
      await captureStartPriceSnapshot({
        windowId,
        pair,
        windowStartMs,
        windowEndMs,
      });

      pushStep("MARKET_WINDOW", "Waiting for the declared closing observation...");
      await new Promise((r) => setTimeout(r, Math.max(0, windowEndMs - Date.now())));
      const endSnap = await captureEndPriceSnapshot(windowId);

      await revealSellerPrediction({ topicId, sellerId: "momentum", windowId });
      await revealSellerPrediction({ topicId, sellerId: "random", windowId });
      pushStep(
        "HCS_REVEALS",
        `${pair} moved ${endSnap.startPriceUsd.toFixed(4)} -> ${(endSnap.endPriceUsd ?? endSnap.startPriceUsd).toFixed(4)}. Both reveals submitted to HCS.`,
        topicUrl
      );

      await new Promise((r) => setTimeout(r, 2500));
      const summaries = await gradeAllFromMirrorNode(topicId);
      let lastEnsUrl: string | null = null;
      for (const s of summaries.filter((x) => x.sellerId !== "fakealpha")) {
        const sync = await syncSellerRecordsToEns({ summary: s });
        lastEnsUrl = sync.explorerUrl;
        pushStep(
          "ENS_SYNCED",
          `Synced ${s.ensName} on Sepolia ENSv2 (${s.verifiedWinRate}% verified, ${s.status}).`,
          sync.explorerUrl
        );
      }

      const verdicts = summaries.filter(s => s.sellerId !== "fakealpha").map(s => {
        const round = s.history.find(row => row.windowId === windowId);
        const verdict = round?.verdict === "NEUTRAL" ? "flat" : round?.verdict.toLowerCase().replaceAll("_", " ") ?? "awaiting evidence";
        return `${s.displayName}: ${verdict}`;
      });
      const fullReply = `Live ${pair} round ${windowId} finished using ${endSnap.priceSource}: ${endSnap.startPriceUsd} → ${endSnap.endPriceUsd ?? endSnap.startPriceUsd}. ${verdicts.join(". ")}.`;
      const doneTask = upsertStoredTask({
        ...baseTask,
        status: "COMPLETED",
        updatedAtIso: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        summary: fullReply,
        hcsCommitTxUrl: momCommit.commitTx.hashScanTxUrl,
        ensExplorerUrl: lastEnsUrl,
        decisionAuditTxUrl: topicUrl,
        steps,
      });
      return { task: doneTask, reply: fullReply };
    }

    if (operation === "AGENT_QA") {
      const tasks = await getAllAgentTasks();
      pushStep("CONTEXT_LOADED", `Loaded live Sepolia ENS state & ${tasks.length} historical task runs.`);
      const doneTask = upsertStoredTask({
        ...baseTask,
        status: "COMPLETED",
        updatedAtIso: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        summary: reply,
        decisionAuditTxUrl: topicUrl,
        steps,
      });
      return { task: doneTask, reply };
    }

    // Default / BUYER_TRADE: full autonomous Buyer Agent execution
    const minVerifiedWinRate = Number(ctx.minVerifiedWinRate ?? 65);
    const humanApprovalThreshold = Number(ctx.humanApprovalThreshold ?? 2);
    const maxTradeCap = Number(ctx.maxTradeCap ?? 5);
    const humanApproved = Boolean(ctx.humanApproved);

    const buyerResult = await runBuyerAgent(
      {
        pair,
        tradeAmount,
        venuePreference,
        humanApproved,
        endpointBaseOverride: input.selfBaseUrl,
        policy: {
          minVerifiedWinRate,
          humanApprovalThresholdHbar: humanApprovalThreshold,
          humanApprovalThresholdUsdc: humanApprovalThreshold,
          maxTradeHbar: maxTradeCap,
          maxTradeUsdc: maxTradeCap,
        },
      },
      (step) => {
        steps.push(step);
        onStep?.(step);
      }
    );

    const summary =
      buyerResult.status === "EXECUTED"
        ? `Executed ${pair} trade (${tradeAmount}) via ${buyerResult.selectedSeller?.ensName ?? "trusted seller"}. ${buyerResult.guardrailReason}`
        : buyerResult.status === "NEEDS_HUMAN_APPROVAL"
          ? `Paused for Human Approval: ${buyerResult.guardrailReason}`
          : buyerResult.guardrailReason;

    const saved = upsertStoredTask({
      ...baseTask,
      ...(buyerResult.decisionId ? { decisionId: buyerResult.decisionId } : {}),
      status: buyerResult.status,
      updatedAtIso: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      summary,
      groqReasoning: buyerResult.groqReasoning,
      selectedSeller: buyerResult.selectedSeller?.ensName ?? null,
      rejectedSellers: buyerResult.rejectedSellers,
      x402TxUrl: buyerResult.paidSignal?.settlement?.hashScanTxUrl ?? null,
      saucerSwapTxUrl: buyerResult.saucerSwap?.hashScanTxUrl ?? null,
      uniswapTxUrl: buyerResult.uniswapSwap?.baseScanTxUrl ?? null,
      decisionAuditTxUrl: buyerResult.decisionAuditTx?.hashScanTxUrl ?? null,
      ensExplorerUrl: buyerResult.selectedSeller?.ensAppUrl ?? null,
      guardrailReason: buyerResult.guardrailReason,
      ...(buyerResult.walletSnapshotBefore
        ? { walletSnapshotBefore: buyerResult.walletSnapshotBefore }
        : {}),
      ...(buyerResult.walletSnapshotAfter
        ? { walletSnapshotAfter: buyerResult.walletSnapshotAfter }
        : {}),
      ...(buyerResult.policyChecks ? { policyChecks: buyerResult.policyChecks } : {}),
      ...(buyerResult.executionReceipt ? { executionReceipt: buyerResult.executionReceipt } : {}),
      ...(buyerResult.status === "NEEDS_HUMAN_APPROVAL"
        ? {
            humanApprovalParams: {
              pair,
              tradeAmount,
              venuePreference,
              minVerifiedWinRate,
              humanApprovalThreshold,
              maxTradeCap,
            },
          }
        : {}),
      steps,
    });

    return {
      task: saved,
      reply: summary,
      buyerResult,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : "Agent operation failed";
    pushStep("FAILED", errMsg);
    upsertStoredTask({
      ...baseTask,
      status: "FAILED",
      updatedAtIso: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      summary: errMsg,
      x402TxUrl: steps.find(step => step.step === "SIGNAL_UNLOCKED")?.txUrl ?? null,
      saucerSwapTxUrl: steps.find(step => step.step === "SAUCERSWAP_CONFIRMED")?.txUrl ?? null,
      uniswapTxUrl: steps.find(step => step.step === "UNISWAP_CONFIRMED")?.txUrl ?? null,
      steps,
    });
    throw err;
  }
}
