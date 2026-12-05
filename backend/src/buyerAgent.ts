import type Groq from "groq-sdk";
import { getEnsParentDomain } from "./config.js";
import { resolveAllSellersFromEns, type EnsAgentProfile } from "./ens.js";
import { invokeGroqWithFallback } from "./groqHelper.js";
import {
  DEFAULT_GUARDRAIL_POLICY,
  evaluateSellerEligibility,
  evaluateTradeGuardrails,
  type TradeGuardrailPolicy,
} from "./guardrails.js";
import { ensureHcsTopicId, postAgentDecisionToHcs } from "./hcs.js";
import {
  executeSaucerSwapTrade,
  getHederaBalances,
  getSaucerSwapQuote,
  type SaucerSwapTradeResult,
} from "./saucerswap.js";
import type {
  BuyerAgentStep,
  HcsSubmitResult,
  MarketPair,
  UniswapSwapResult,
  VenuePreference,
} from "./types.js";
import {
  executeUniswapSwapBaseSepolia,
  fetchUniswapEthUsdcPrice,
  getBaseSepoliaBalances,
} from "./uniswap.js";
import { payAndFetchSignal, type PaidSignalResult } from "./x402Client.js";

export type { BuyerAgentStep, VenuePreference };

export interface BuyerAgentRunInput {
  pair: MarketPair;
  tradeAmount: number;
  venuePreference?: VenuePreference;
  policy?: Partial<TradeGuardrailPolicy>;
  humanApproved?: boolean;
  /** Optional local base URL override when running backend locally before deploying HTTPS endpoints */
  endpointBaseOverride?: string;
}

export interface BuyerAgentRunResult {
  status: "EXECUTED" | "NEEDS_HUMAN_APPROVAL" | "ABORTED_NO_TRUSTED_SELLER" | "REJECTED_BY_GUARDRAIL";
  groqReasoning: string;
  selectedSeller: EnsAgentProfile | null;
  rejectedSellers: Array<{ ensName: string; reason: string }>;
  paidSignal: PaidSignalResult | null;
  routedVenues: Array<"UNISWAP_BASE_SEPOLIA" | "SAUCERSWAP_HEDERA">;
  uniswapSwap: UniswapSwapResult | null;
  saucerSwap: SaucerSwapTradeResult | null;
  decisionAuditTx: HcsSubmitResult | null;
  steps: BuyerAgentStep[];
  guardrailReason: string;
}

interface GroqSelectionPlan {
  selectedEnsName: string | null;
  reasoning: string;
  modelUsed: string;
}

/**
 * Asks Groq (trying configured model, then active tool-capable models on the account)
 * with function/tool calling to evaluate live Sepolia ENS seller records and pick the best verified seller.
 */
async function selectSellerWithGroq(params: {
  profiles: EnsAgentProfile[];
  pair: MarketPair;
  tradeAmount: number;
  policy: TradeGuardrailPolicy;
}): Promise<GroqSelectionPlan> {
  const sellerBriefs = params.profiles.map((p) => {
    const check = evaluateSellerEligibility(p, params.policy);
    return {
      ensName: p.ensName,
      claimedWinRate: p.claimedWinRate,
      verifiedWinRate: p.verifiedWinRate,
      cheatCount: p.cheatCount,
      status: p.status,
      priceHbar: p.priceHbar,
      paymentPreference: p.paymentPreference,
      endpoint: p.endpoint,
      deterministicCheck: check,
    };
  });

  const tools: Groq.Chat.Completions.ChatCompletionTool[] = [
    {
      type: "function",
      function: {
        name: "commit_seller_selection",
        description:
          "Record which verified ENS signal seller to pay via x402, or null if none pass the policy.",
        parameters: {
          type: "object",
          properties: {
            selectedEnsName: {
              type: ["string", "null"],
              description: "Exact ENS subname chosen (e.g. momentum.receipts-agent.eth) or null",
            },
            reasoning: {
              type: "string",
              description:
                "Concise 2-3 sentence explanation citing verifiedWinRate vs claimedWinRate and why cheaters/untrusted bots were rejected.",
            },
          },
          required: ["selectedEnsName", "reasoning"],
        },
      },
    },
  ];

  const { completion, modelUsed } = await invokeGroqWithFallback({
    messages: [
      {
        role: "system",
        content:
          "You are the Receipts autonomous DeFi portfolio agent. Never trust claimedWinRate. Reject any PRUNED seller, anyone with cheatCount > 0, and anyone below minVerifiedWinRate. Call commit_seller_selection with your choice.",
      },
      {
        role: "user",
        content: JSON.stringify({
          goal: `Buy a trusted ${params.pair} signal and evaluate trading ${params.tradeAmount}`,
          minVerifiedWinRate: params.policy.minVerifiedWinRate,
          resolvedEnsProfiles: sellerBriefs,
        }),
      },
    ],
    tools,
    toolChoice: { type: "function", function: { name: "commit_seller_selection" } },
  });

  const toolCall = completion.choices[0]?.message?.tool_calls?.[0];
  if (toolCall && toolCall.type === "function" && toolCall.function.arguments) {
    const parsed = JSON.parse(toolCall.function.arguments) as Partial<GroqSelectionPlan>;
    return {
      selectedEnsName: parsed.selectedEnsName ?? null,
      reasoning:
        parsed.reasoning ||
        "Evaluated live ENSv2 Sepolia profiles and selected highest verified win rate.",
      modelUsed,
    };
  }

  return {
    selectedEnsName: null,
    reasoning: completion.choices[0]?.message?.content || "No eligible seller selected.",
    modelUsed,
  };
}

function buildPayableEndpoint(rawEndpoint: string, pair: MarketPair, overrideBase?: string): string {
  const parsed = new URL(rawEndpoint);
  if (overrideBase) {
    const override = new URL(overrideBase);
    parsed.protocol = override.protocol;
    parsed.host = override.host;
  }
  parsed.searchParams.set("pair", pair);
  return parsed.toString();
}

export async function runBuyerAgent(
  input: BuyerAgentRunInput,
  onStep?: (step: BuyerAgentStep) => void
): Promise<BuyerAgentRunResult> {
  const steps: BuyerAgentStep[] = [];
  const emit = (step: string, detail: string, txUrl?: string) => {
    const entry: BuyerAgentStep = {
      step,
      detail,
      timestampIso: new Date().toISOString(),
      ...(txUrl ? { txUrl } : {}),
    };
    steps.push(entry);
    onStep?.(entry);
  };

  const policy: TradeGuardrailPolicy = {
    ...DEFAULT_GUARDRAIL_POLICY,
    ...input.policy,
  };
  const topicId = await ensureHcsTopicId();
  const buyerEns = `buyer.${getEnsParentDomain()}`;

  // 1. Live ENS Discovery on Ethereum Sepolia
  emit("ENS_DISCOVERY", `Resolving live ENSIP-26 & ENSIP-31 profiles under ${getEnsParentDomain()} on Sepolia...`);
  const profiles = await resolveAllSellersFromEns();
  const rejectedSellers: Array<{ ensName: string; reason: string }> = [];
  const eligibleProfiles: EnsAgentProfile[] = [];

  for (const p of profiles) {
    const check = evaluateSellerEligibility(p, policy);
    if (check.eligible) {
      eligibleProfiles.push(p);
    } else {
      rejectedSellers.push({ ensName: p.ensName, reason: check.reason });
    }
  }

  // 2. Groq Reasoning & Selection
  emit("GROQ_EVALUATION", "Groq reasoning engine analyzing live ENSv2 verified win rates and cheat records...");
  const groqPlan = await selectSellerWithGroq({
    profiles,
    pair: input.pair,
    tradeAmount: input.tradeAmount,
    policy,
  });
  emit(
    "GROQ_REASONED",
    `Groq ${groqPlan.modelUsed} selected ${groqPlan.selectedEnsName ?? "NONE"}: ${groqPlan.reasoning}`
  );

  // Deterministic enforcement: Groq cannot override eligibility checks to pick a PRUNED seller
  const selectedSeller =
    eligibleProfiles.find((p) => p.ensName === groqPlan.selectedEnsName) ??
    eligibleProfiles.sort((a, b) => (b.verifiedWinRate ?? 0) - (a.verifiedWinRate ?? 0))[0] ??
    null;

  if (!selectedSeller || !selectedSeller.endpoint) {
    emit(
      "ABORTED",
      `No trusted seller meets >= ${policy.minVerifiedWinRate}% verified win rate. Protecting capital — no signal bought, no swap executed.`
    );
    const audit = await postAgentDecisionToHcs(topicId, {
      buyerEns,
      selectedSeller: null,
      rejectedSellers,
      guardrails: {
        minWinRatePassed: false,
        maxCapPassed: true,
        slippagePassed: true,
        humanApproved: Boolean(input.humanApproved),
      },
      routedVenue: "NONE",
      summary: groqPlan.reasoning,
      timestampMs: Date.now(),
    });
    emit("HCS_AUDIT", "Logged refusal decision to Hedera HCS", audit.hashScanTxUrl);

    return {
      status: "ABORTED_NO_TRUSTED_SELLER",
      groqReasoning: groqPlan.reasoning,
      selectedSeller: null,
      rejectedSellers,
      paidSignal: null,
      routedVenues: [],
      uniswapSwap: null,
      saucerSwap: null,
      decisionAuditTx: audit,
      steps,
      guardrailReason: "All sellers failed deterministic verifiedWinRate / anti-cheat eligibility.",
    };
  }

  emit(
    "SELLER_SELECTED",
    `Selected ${selectedSeller.ensName} (${selectedSeller.verifiedWinRate}% verified). Rejected: ${rejectedSellers.map((r) => `${r.ensName} (${r.reason})`).join("; ")}`,
    selectedSeller.ensAppUrl
  );

  // 3. Pay $0.02 (0.05 HBAR) via x402 -> Blocky402 on Hedera Testnet
  const targetEndpoint = buildPayableEndpoint(
    selectedSeller.endpoint,
    input.pair,
    input.endpointBaseOverride
  );
  emit(
    "X402_PAYMENT",
    `Paying ${selectedSeller.priceHbar ?? 0.05} HBAR via x402 (${selectedSeller.paymentPreference ?? "hedera:testnet"}) to unlock ${input.pair} signal...`
  );
  const paidSignal = await payAndFetchSignal(targetEndpoint);
  const signalDirection = paidSignal.payload.signal.direction;
  emit(
    "SIGNAL_UNLOCKED",
    `Unlocked ${paidSignal.payload.signal.pair}: ${signalDirection} (${paidSignal.payload.signal.rationale})`,
    paidSignal.settlement?.hashScanTxUrl ?? undefined
  );

  // 4. Determine Smart Asset Routing, Inspect Held Balances & Estimate Live Slippage
  const pref = input.venuePreference ?? "AUTO";
  const routedVenues: Array<"UNISWAP_BASE_SEPOLIA" | "SAUCERSWAP_HEDERA"> =
    pref === "BOTH"
      ? ["UNISWAP_BASE_SEPOLIA", "SAUCERSWAP_HEDERA"]
      : pref === "UNISWAP_BASE_SEPOLIA"
        ? ["UNISWAP_BASE_SEPOLIA"]
        : pref === "SAUCERSWAP_HEDERA"
          ? ["SAUCERSWAP_HEDERA"]
          : input.pair === "ETH/USDC"
            ? ["UNISWAP_BASE_SEPOLIA"]
            : ["SAUCERSWAP_HEDERA"];

  const balanceNotes: string[] = [];
  if (routedVenues.includes("UNISWAP_BASE_SEPOLIA")) {
    const baseBal = await getBaseSepoliaBalances();
    const tradePlan =
      signalDirection === "UP"
        ? `Signal UP -> buy WETH using held USDC`
        : `Signal DOWN -> buy USDC using held ${baseBal.wethWei > 0n ? "WETH" : "ETH"}`;
    balanceNotes.push(
      `Base Sepolia holds ${baseBal.usdcFormatted} USDC, ${baseBal.ethFormatted} ETH, ${baseBal.wethFormatted} WETH (${tradePlan})`
    );
  }
  if (routedVenues.includes("SAUCERSWAP_HEDERA")) {
    const hBal = await getHederaBalances();
    const hPlan =
      signalDirection === "UP" && hBal.sauceRaw > 0n
        ? `Signal UP -> rotate held SAUCE -> HBAR (or HBAR -> SAUCE if small)`
        : `Buy SAUCE using held HBAR`;
    balanceNotes.push(
      `Hedera Testnet holds ${hBal.hbarFormatted} HBAR & ${hBal.sauceFormatted} SAUCE (${hPlan})`
    );
  }
  if (balanceNotes.length > 0) {
    emit("WALLET_BALANCES", balanceNotes.join(" | "));
  }

  let estimatedSlippagePct = 0.25;
  if (routedVenues.includes("SAUCERSWAP_HEDERA")) {
    const ssQuote = await getSaucerSwapQuote(
      input.pair === "HBAR/SAUCE" ? input.tradeAmount : 1
    );
    estimatedSlippagePct = Math.max(estimatedSlippagePct, ssQuote.priceImpactPct);
  }
  if (routedVenues.includes("UNISWAP_BASE_SEPOLIA")) {
    const uniQuote = await fetchUniswapEthUsdcPrice();
    estimatedSlippagePct = Math.max(estimatedSlippagePct, uniQuote.priceImpactPct);
  }

  // 5. Deterministic Risk Guardrails
  const guardrailDecision = evaluateTradeGuardrails({
    pair: input.pair,
    tradeAmount: input.tradeAmount,
    sellerVerifiedWinRate: selectedSeller.verifiedWinRate ?? 0,
    estimatedSlippagePct,
    policy,
    humanApproved: Boolean(input.humanApproved),
  });

  if (guardrailDecision.status === "NEEDS_HUMAN_APPROVAL") {
    emit("NEEDS_HUMAN_APPROVAL", guardrailDecision.reason);
    return {
      status: "NEEDS_HUMAN_APPROVAL",
      groqReasoning: groqPlan.reasoning,
      selectedSeller,
      rejectedSellers,
      paidSignal,
      routedVenues,
      uniswapSwap: null,
      saucerSwap: null,
      decisionAuditTx: null,
      steps,
      guardrailReason: guardrailDecision.reason,
    };
  }

  if (guardrailDecision.status === "REJECTED") {
    emit("GUARDRAIL_REJECTED", guardrailDecision.reason);
    const audit = await postAgentDecisionToHcs(topicId, {
      buyerEns,
      selectedSeller: selectedSeller.ensName,
      rejectedSellers,
      ...(paidSignal.settlement?.transaction ? { x402TxHash: paidSignal.settlement.transaction } : {}),
      guardrails: guardrailDecision.checks,
      routedVenue: "NONE",
      summary: `${groqPlan.reasoning} | Trade rejected: ${guardrailDecision.reason}`,
      timestampMs: Date.now(),
    });
    return {
      status: "REJECTED_BY_GUARDRAIL",
      groqReasoning: groqPlan.reasoning,
      selectedSeller,
      rejectedSellers,
      paidSignal,
      routedVenues,
      uniswapSwap: null,
      saucerSwap: null,
      decisionAuditTx: audit,
      steps,
      guardrailReason: guardrailDecision.reason,
    };
  }

  emit("GUARDRAILS_PASSED", guardrailDecision.reason);

  // 6. Execute Real Onchain Swap(s)
  let uniswapSwap: UniswapSwapResult | null = null;
  let saucerSwap: SaucerSwapTradeResult | null = null;

  if (routedVenues.includes("SAUCERSWAP_HEDERA")) {
    const hbarAmount = input.pair === "HBAR/SAUCE" ? input.tradeAmount : 1;
    emit(
      "SAUCERSWAP_EXEC",
      `Executing ${signalDirection} signal swap (${hbarAmount} HBAR scale) on SaucerSwap Testnet (0.0.19264)...`
    );
    saucerSwap = await executeSaucerSwapTrade({
      amountHbar: hbarAmount,
      signalDirection,
      maxSlippagePct: policy.maxSlippagePct,
    });
    emit(
      "SAUCERSWAP_CONFIRMED",
      `Swapped ${saucerSwap.amountInFormatted} ${saucerSwap.tokenInSymbol} -> ~${saucerSwap.expectedOutFormatted} ${saucerSwap.tokenOutSymbol} on SaucerSwap Testnet`,
      saucerSwap.hashScanTxUrl
    );
  }

  if (routedVenues.includes("UNISWAP_BASE_SEPOLIA")) {
    const usdcAmount = input.pair === "ETH/USDC" ? String(input.tradeAmount) : "1";
    emit(
      "UNISWAP_EXEC",
      `Executing ${signalDirection} signal swap (~${usdcAmount} USD size) on Base Sepolia Uniswap...`
    );
    uniswapSwap = await executeUniswapSwapBaseSepolia({
      signalDirection,
      amountHuman: usdcAmount,
      slippageTolerance: policy.maxSlippagePct,
    });
    emit(
      "UNISWAP_CONFIRMED",
      `Swapped ${uniswapSwap.amountInFormatted ?? usdcAmount} ${uniswapSwap.tokenInSymbol ?? "USDC"} -> ~${uniswapSwap.expectedOutFormatted ?? ""} ${uniswapSwap.tokenOutSymbol ?? "WETH"} on Base Sepolia (Block ${uniswapSwap.blockNumber})`,
      uniswapSwap.baseScanTxUrl
    );
  }

  // 7. Write Final AI Decision Audit Trail to Hedera HCS
  const primaryVenue = saucerSwap ? "SAUCERSWAP_HEDERA" : "UNISWAP_BASE_SEPOLIA";
  const auditTx = await postAgentDecisionToHcs(topicId, {
    buyerEns,
    selectedSeller: selectedSeller.ensName,
    rejectedSellers,
    ...(paidSignal.settlement?.transaction ? { x402TxHash: paidSignal.settlement.transaction } : {}),
    guardrails: guardrailDecision.checks,
    routedVenue: primaryVenue,
    ...(saucerSwap?.transactionId
      ? { swapTxHash: saucerSwap.transactionId, swapTxUrl: saucerSwap.hashScanTxUrl }
      : uniswapSwap?.txHash
        ? { swapTxHash: uniswapSwap.txHash, swapTxUrl: uniswapSwap.baseScanTxUrl }
        : {}),
    summary: groqPlan.reasoning,
    timestampMs: Date.now(),
  });
  emit("HCS_AUDIT", "Published full AI decision & guardrail audit trail to Hedera HCS", auditTx.hashScanTxUrl);

  return {
    status: "EXECUTED",
    groqReasoning: groqPlan.reasoning,
    selectedSeller,
    rejectedSellers,
    paidSignal,
    routedVenues,
    uniswapSwap,
    saucerSwap,
    decisionAuditTx: auditTx,
    steps,
    guardrailReason: guardrailDecision.reason,
  };
}
