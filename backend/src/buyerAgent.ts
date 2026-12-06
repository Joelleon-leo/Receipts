import { gradeAllFromMirrorNode } from "./grader.js";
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
import { ensureHcsTopicId, postAgentDecisionToHcs, submitHcsMessage } from "./hcs.js";
import {
  executeSaucerSwapTrade,
  getHederaBalances,
  getSaucerSwapQuote,
  SAUCERSWAP_TESTNET,
  type SaucerSwapTradeResult,
} from "./saucerswap.js";
import type {
  BuyerAgentStep,
  ExecutionReceiptDetails,
  HcsSubmitResult,
  MarketPair,
  PolicyCheckItem,
  UniswapSwapResult,
  VenuePreference,
  WalletBalancesSnapshot,
} from "./types.js";
import {
  BASE_SEPOLIA_UNISWAP_V3,
  executeUniswapSwapBaseSepolia,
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
  decisionId?: string;
  status: "EXECUTED" | "NEEDS_HUMAN_APPROVAL" | "ABORTED_NO_TRUSTED_SELLER" | "REJECTED_BY_GUARDRAIL";
  groqReasoning: string;
  selectedSeller: EnsAgentProfile | null;
  rejectedSellers: Array<{ ensName: string; reason: string }>;
  paidSignal: PaidSignalResult | null;
  routedVenues: Array<"UNISWAP_BASE_SEPOLIA" | "SAUCERSWAP_HEDERA">;
  uniswapSwap: UniswapSwapResult | null;
  saucerSwap: SaucerSwapTradeResult | null;
  decisionAuditTx: HcsSubmitResult | null;
  walletSnapshotBefore?: WalletBalancesSnapshot;
  walletSnapshotAfter?: WalletBalancesSnapshot;
  policyChecks?: PolicyCheckItem[];
  executionReceipt?: ExecutionReceiptDetails;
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
                "Concise 2-3 sentence explanation citing the recorded directional accuracy and why cheaters/untrusted bots were rejected.",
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

function validateSellerEndpointUrl(parsed: URL): void {
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === "localhost" || host === "127.0.0.1";
  const isPrivateOrMetadata =
    host === "0.0.0.0" ||
    host === "::1" ||
    host.startsWith("169.254.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);

  if (isPrivateOrMetadata) {
    throw new Error(`SSRF guardrail blocked unsafe seller endpoint host: ${host}`);
  }
  if (parsed.protocol !== "https:" && !(isLoopback && parsed.protocol === "http:")) {
    throw new Error(`SSRF guardrail requires HTTPS seller endpoint (got ${parsed.protocol})`);
  }
}

function buildPayableEndpoint(rawEndpoint: string, pair: MarketPair, overrideBase?: string): string {
  const parsed = new URL(rawEndpoint);
  if (overrideBase) {
    const override = new URL(overrideBase);
    parsed.protocol = override.protocol;
    parsed.host = override.host;
  }
  validateSellerEndpointUrl(parsed);
  parsed.searchParams.set("pair", pair);
  return parsed.toString();
}

export async function runBuyerAgent(
  input: BuyerAgentRunInput,
  onStep?: (step: BuyerAgentStep) => void
): Promise<BuyerAgentRunResult> {
  const decisionId = `DEC-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`;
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
  const expectedVenue = input.pair === "ETH/USDC" ? "UNISWAP_BASE_SEPOLIA" : "SAUCERSWAP_HEDERA";
  if (input.venuePreference && input.venuePreference !== "AUTO" && input.venuePreference !== expectedVenue) {
    throw new Error("Choose the execution venue matching the signal pair.");
  }
  const [profiles, summaries] = await Promise.all([resolveAllSellersFromEns(), gradeAllFromMirrorNode(topicId)]);
  const rejectedSellers: Array<{ ensName: string; reason: string }> = [];
  const eligibleSellers: Array<{
    profile: EnsAgentProfile;
    pairAccuracy: number;
    scoredRounds: number;
  }> = [];

  for (const p of profiles) {
    const summary = summaries.find(row => row.sellerId === p.sellerId);
    const rounds = summary?.history.filter(row => row.pair === input.pair &&
      ["WIN", "LOSS", "AUTO_LOSS_NO_REVEAL"].includes(row.verdict)) ?? [];
    const wins = rounds.filter(row => row.verdict === "WIN").length;
    const pairAccuracy = rounds.length ? 100 * wins / rounds.length : 0;
    const check = evaluateSellerEligibility({ ...p, verifiedWinRate: p.verifiedWinRate == null ? null : pairAccuracy }, policy);
    let reason: string | undefined;
    if (summary?.cheatCount) {
      reason = `HCS history contains ${summary.cheatCount} integrity flag(s).`;
    } else if (!summary || !rounds.length) {
      reason = `No scored ${input.pair} rounds. Flat and ungradable forecasts do not count toward accuracy.`;
    } else if (p.verifiedWinRate !== summary.verifiedWinRate) {
      reason = "The published ENS score differs from the gateway grade.";
    } else if (pairAccuracy < policy.minVerifiedWinRate) {
      reason = `${wins}/${rounds.length} directional hits for ${input.pair}, below the ${policy.minVerifiedWinRate}% threshold.`;
    } else if (!check.eligible) {
      reason = check.reason;
    }

    if (reason) {
      rejectedSellers.push({ ensName: p.ensName, reason });
    } else {
      eligibleSellers.push({ profile: p, pairAccuracy, scoredRounds: rounds.length });
    }
  }

  // Rank using verified results for the selected market before asking Groq to reason.
  eligibleSellers.sort((a, b) => b.pairAccuracy - a.pairAccuracy ||
    b.scoredRounds - a.scoredRounds ||
    a.profile.ensName.localeCompare(b.profile.ensName));
  const leader = eligibleSellers[0];
  const leaders = leader ? eligibleSellers
    .filter(s => s.pairAccuracy === leader.pairAccuracy && s.scoredRounds === leader.scoredRounds) : [];
  let groqPlan: GroqSelectionPlan = {
    selectedEnsName: leader?.profile.ensName ?? null,
    reasoning: leader
      ? `Ranked eligible sellers by verified ${input.pair} accuracy and scored sample size.`
      : "Every seller failed the evidence or policy checks.",
    modelUsed: "policy",
  };
  if (leader) {
    emit("GROQ_EVALUATION", `Top eligible ${input.pair} score: ${leader.pairAccuracy.toFixed(1)}% across ${leader.scoredRounds} scored round(s).`);
    try {
      groqPlan = await selectSellerWithGroq({
        profiles: leaders.map(s => ({ ...s.profile, verifiedWinRate: s.pairAccuracy })),
        pair: input.pair,
        tradeAmount: input.tradeAmount,
        policy,
      });
      emit("GROQ_REASONED", `Groq ${groqPlan.modelUsed} recommended ${groqPlan.selectedEnsName ?? "no seller"}: ${groqPlan.reasoning}`);
    } catch {
      emit("GROQ_REASONED", "Groq selection unavailable. Applying the verified seller ranking.");
    }
  }
  const selected = leaders.find(s => s.profile.ensName === groqPlan.selectedEnsName) ?? leader;
  const selectedSeller = selected?.profile;

  if (!selected || !selectedSeller?.endpoint) {
    const refusal = `No seller qualifies for ${input.pair}. The buyer stopped before purchasing a signal.`;
    emit("ABORTED", refusal);
    for (const seller of rejectedSellers) {
      emit("ABORTED", `${seller.ensName}: ${seller.reason}`);
    }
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
      guardrailReason: refusal,
    };
  }
  const selectedAccuracy = selected.pairAccuracy;

  emit(
    "SELLER_SELECTED",
    `Selected ${selectedSeller.ensName} (${selectedAccuracy.toFixed(1)}% verified for ${input.pair}). Rejected: ${rejectedSellers.map((r) => `${r.ensName} (${r.reason})`).join("; ")}`,
    selectedSeller.ensAppUrl
  );

  const unitLabel = input.pair === "ETH/USDC" ? "USDC" : "HBAR";
  const effectiveCap = input.pair === "ETH/USDC" ? policy.maxTradeUsdc : policy.maxTradeHbar;
  const effectiveApprovalLimit =
    input.pair === "ETH/USDC" ? policy.humanApprovalThresholdUsdc : policy.humanApprovalThresholdHbar;

  const invalidSize = !Number.isFinite(input.tradeAmount) || input.tradeAmount <= 0 || input.tradeAmount > effectiveCap;
  if (invalidSize || (input.tradeAmount > effectiveApprovalLimit && !input.humanApproved)) {
    const reason = invalidSize
      ? `Requested amount must be positive and within ${effectiveCap} ${unitLabel}.`
      : `Authorize a research fee up to 0.05 HBAR and a trade budget of ${input.tradeAmount} ${unitLabel}. No signal has been purchased.`;
    emit(invalidSize ? "GUARDRAIL_REJECTED" : "NEEDS_HUMAN_APPROVAL", reason);
    return {
      decisionId, status: invalidSize ? "REJECTED_BY_GUARDRAIL" : "NEEDS_HUMAN_APPROVAL",
      groqReasoning: groqPlan.reasoning, selectedSeller, rejectedSellers, paidSignal: null,
      routedVenues: [], uniswapSwap: null, saucerSwap: null, decisionAuditTx: null, steps, guardrailReason: reason,
    };
  }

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
  const delivery = paidSignal.payload.signal;
  if (!paidSignal.settlement?.success || !paidSignal.settlement.transaction ||
      !paidSignal.payload.ok || delivery.pair !== input.pair || delivery.ensName !== selectedSeller.ensName ||
      delivery.sellerId !== selectedSeller.sellerId || !["UP", "DOWN"].includes(delivery.direction)) {
    throw new Error("Payment or signal identity could not be verified. Trade stopped.");
  }
  const signalDirection = delivery.direction;
  emit(
    "SIGNAL_UNLOCKED",
    `Unlocked ${paidSignal.payload.signal.pair}: ${signalDirection} (${paidSignal.payload.signal.rationale})`,
    paidSignal.settlement?.hashScanTxUrl ?? undefined
  );

  // 4. Determine Smart Asset Routing, Inspect Held Balances & Estimate Live Slippage
  const routedVenues: Array<"UNISWAP_BASE_SEPOLIA" | "SAUCERSWAP_HEDERA"> = [expectedVenue];

  const balanceNotes: string[] = [];
  const walletSnapshotBefore: WalletBalancesSnapshot = {
    capturedAtIso: new Date().toISOString(),
  };

  if (routedVenues.includes("UNISWAP_BASE_SEPOLIA")) {
    const baseBal = await getBaseSepoliaBalances();
    walletSnapshotBefore.baseSepolia = {
      address: baseBal.address,
      ethFormatted: baseBal.ethFormatted,
      usdcFormatted: baseBal.usdcFormatted,
      wethFormatted: baseBal.wethFormatted,
    };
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
    walletSnapshotBefore.hederaTestnet = {
      accountId: hBal.accountId,
      hbarFormatted: hBal.hbarFormatted,
      sauceFormatted: hBal.sauceFormatted,
    };
    const hPlan =
      signalDirection === "UP"
        ? `Signal UP -> rotate held SAUCE -> HBAR`
        : `Buy SAUCE using held HBAR`;
    balanceNotes.push(
      `Hedera Testnet holds ${hBal.hbarFormatted} HBAR & ${hBal.sauceFormatted} SAUCE (${hPlan})`
    );
  }
  if (balanceNotes.length > 0) {
    emit("WALLET_BALANCES", balanceNotes.join(" | "));
  }

  const estimatedSlippagePct = expectedVenue === "SAUCERSWAP_HEDERA"
    ? (await getSaucerSwapQuote(input.tradeAmount)).priceImpactPct
    : undefined;

  // 5. Deterministic Risk Guardrails
  const guardrailDecision = evaluateTradeGuardrails({
    pair: input.pair,
    tradeAmount: input.tradeAmount,
    sellerVerifiedWinRate: selectedAccuracy,
    estimatedSlippagePct,
    policy,
    humanApproved: Boolean(input.humanApproved),
  });

  const policyChecks: PolicyCheckItem[] = [
    {
      label: "Seller not PRUNED & 0 cheats",
      passed: selectedSeller.status !== "PRUNED" && selectedSeller.cheatCount === 0,
      detail: `${selectedSeller.ensName} (${selectedSeller.status}, ${selectedSeller.cheatCount} cheats)`,
    },
    {
      label: `Verified accuracy >= ${policy.minVerifiedWinRate}%`,
      passed: guardrailDecision.checks.minWinRatePassed,
      detail: `${selectedAccuracy.toFixed(1)}% verified for ${input.pair}`,
    },
    {
      label: `Trade size <= ${effectiveCap} ${unitLabel}`,
      passed: guardrailDecision.checks.maxCapPassed,
      detail: `${input.tradeAmount} ${unitLabel} requested`,
    },
    ...(estimatedSlippagePct === undefined ? [] : [{
      label: `Quoted price impact <= ${policy.maxSlippagePct}%`,
      passed: guardrailDecision.checks.slippagePassed,
      detail: `${estimatedSlippagePct.toFixed(2)}% estimated`,
    }]),
    {
      label: "Human approval policy",
      passed: guardrailDecision.checks.humanApproved,
      detail:
        input.tradeAmount > effectiveApprovalLimit
          ? input.humanApproved
            ? "Explicitly approved by user"
            : `Paused above ${effectiveApprovalLimit} ${unitLabel} threshold`
          : `Auto-approved (<= ${effectiveApprovalLimit} ${unitLabel})`,
    },
  ];

  if (guardrailDecision.status === "NEEDS_HUMAN_APPROVAL") {
    emit("NEEDS_HUMAN_APPROVAL", guardrailDecision.reason);
    return {
      decisionId,
      status: "NEEDS_HUMAN_APPROVAL",
      groqReasoning: groqPlan.reasoning,
      selectedSeller,
      rejectedSellers,
      paidSignal,
      routedVenues,
      uniswapSwap: null,
      saucerSwap: null,
      decisionAuditTx: null,
      walletSnapshotBefore,
      policyChecks,
      steps,
      guardrailReason: guardrailDecision.reason,
    };
  }

  if (guardrailDecision.status === "REJECTED") {
    emit("GUARDRAIL_REJECTED", guardrailDecision.reason);
    const audit = await postAgentDecisionToHcs(topicId, {
      stage: "RESULT",
      decisionId,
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
      decisionId,
      status: "REJECTED_BY_GUARDRAIL",
      groqReasoning: groqPlan.reasoning,
      selectedSeller,
      rejectedSellers,
      paidSignal,
      routedVenues,
      uniswapSwap: null,
      saucerSwap: null,
      decisionAuditTx: audit,
      walletSnapshotBefore,
      policyChecks,
      steps,
      guardrailReason: guardrailDecision.reason,
    };
  }

  emit("GUARDRAILS_PASSED", guardrailDecision.reason);

  // Stage 1 HCS Audit: Pre-execution AGENT_INTENT before touching DEX wallets
  const intendedVenue = routedVenues.includes("SAUCERSWAP_HEDERA")
    ? "SAUCERSWAP_HEDERA"
    : "UNISWAP_BASE_SEPOLIA";
  await submitHcsMessage(
    topicId,
    {
      type: "AGENT_DECISION",
      version: 1,
      stage: "INTENT",
      decisionId,
      buyerEns,
      selectedSeller: selectedSeller.ensName,
      rejectedSellers,
      ...(paidSignal.settlement?.transaction ? { x402TxHash: paidSignal.settlement.transaction } : {}),
      guardrails: guardrailDecision.checks,
      routedVenue: intendedVenue,
      summary: `Pre-execution intent (${input.pair} ${signalDirection}, size ${input.tradeAmount})`,
      timestampMs: Date.now(),
    },
    { waitForMirror: false }
  );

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
    policyChecks.push({
      label: "Uniswap execution limits",
      passed: true,
      detail: `Execution quote checked against the ${policy.maxSlippagePct}% limit.`,
    });
    emit(
      "UNISWAP_CONFIRMED",
      `Swapped ${uniswapSwap.amountInFormatted ?? usdcAmount} ${uniswapSwap.tokenInSymbol ?? "USDC"} -> ~${uniswapSwap.expectedOutFormatted ?? ""} ${uniswapSwap.tokenOutSymbol ?? "WETH"} on Base Sepolia (Block ${uniswapSwap.blockNumber})`,
      uniswapSwap.baseScanTxUrl
    );
  }

  // 7. Capture Post-Execution Wallet Snapshot & Write Stage 2 HCS Audit (AGENT_RESULT)
  const walletSnapshotAfter: WalletBalancesSnapshot = {
    capturedAtIso: new Date().toISOString(),
  };
  if (routedVenues.includes("UNISWAP_BASE_SEPOLIA")) {
    const baseAfter = await getBaseSepoliaBalances().catch(() => null);
    if (baseAfter) {
      walletSnapshotAfter.baseSepolia = {
        address: baseAfter.address,
        ethFormatted: baseAfter.ethFormatted,
        usdcFormatted: baseAfter.usdcFormatted,
        wethFormatted: baseAfter.wethFormatted,
      };
    }
  }
  if (routedVenues.includes("SAUCERSWAP_HEDERA")) {
    const hAfter = await getHederaBalances().catch(() => null);
    if (hAfter) {
      walletSnapshotAfter.hederaTestnet = {
        accountId: hAfter.accountId,
        hbarFormatted: hAfter.hbarFormatted,
        sauceFormatted: hAfter.sauceFormatted,
      };
    }
  }

  const executionReceipt: ExecutionReceiptDetails | undefined = uniswapSwap
    ? {
        network: "Base Sepolia (84532)",
        venue: uniswapSwap.routing,
        routerAddressOrId: BASE_SEPOLIA_UNISWAP_V3.swapRouter02,
        signalDirection,
        pair: input.pair,
        tokenInSymbol: uniswapSwap.tokenInSymbol ?? "USDC",
        tokenOutSymbol: uniswapSwap.tokenOutSymbol ?? "WETH",
        amountInFormatted: uniswapSwap.amountInFormatted ?? String(input.tradeAmount),
        expectedOutFormatted: uniswapSwap.expectedOutFormatted ?? uniswapSwap.expectedOutRaw,
        blockNumberOrTxId: `Block ${uniswapSwap.blockNumber}`,
        explorerUrl: uniswapSwap.baseScanTxUrl,
      }
    : saucerSwap
      ? {
          network: "Hedera Testnet",
          venue: "SaucerSwap V1 Router V3",
          routerAddressOrId: SAUCERSWAP_TESTNET.routerContractId,
          signalDirection,
          pair: input.pair,
          tokenInSymbol: saucerSwap.tokenInSymbol,
          tokenOutSymbol: saucerSwap.tokenOutSymbol,
          amountInFormatted: saucerSwap.amountInFormatted,
          expectedOutFormatted: saucerSwap.expectedOutFormatted,
          minOutEnforced: saucerSwap.minSauceOutFormatted,
          blockNumberOrTxId: saucerSwap.transactionId,
          explorerUrl: saucerSwap.hashScanTxUrl,
        }
      : undefined;

  const primaryVenue = saucerSwap ? "SAUCERSWAP_HEDERA" : "UNISWAP_BASE_SEPOLIA";
  const auditTx = await postAgentDecisionToHcs(topicId, {
    stage: "RESULT",
    decisionId,
    buyerEns,
    selectedSeller: selectedSeller.ensName,
    rejectedSellers,
    ...(paidSignal.settlement?.transaction ? { x402TxHash: paidSignal.settlement.transaction } : {}),
    guardrails: { ...guardrailDecision.checks, slippagePassed: Boolean(uniswapSwap) || guardrailDecision.checks.slippagePassed },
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
    decisionId,
    status: "EXECUTED",
    groqReasoning: groqPlan.reasoning,
    selectedSeller,
    rejectedSellers,
    paidSignal,
    routedVenues,
    uniswapSwap,
    saucerSwap,
    decisionAuditTx: auditTx,
    walletSnapshotBefore,
    walletSnapshotAfter,
    policyChecks,
    ...(executionReceipt ? { executionReceipt } : {}),
    steps,
    guardrailReason: guardrailDecision.reason,
  };
}
