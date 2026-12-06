import type { EnsAgentProfile } from "./ens.js";
import type { MarketPair } from "./types.js";

export interface TradeGuardrailPolicy {
  minVerifiedWinRate: number;
  maxTradeUsdc: number;
  maxTradeHbar: number;
  maxSlippagePct: number;
  humanApprovalThresholdUsdc: number;
  humanApprovalThresholdHbar: number;
}

export const DEFAULT_GUARDRAIL_POLICY: TradeGuardrailPolicy = {
  minVerifiedWinRate: 65,
  maxTradeUsdc: 5,
  maxTradeHbar: 5,
  maxSlippagePct: 1.0,
  humanApprovalThresholdUsdc: 2,
  humanApprovalThresholdHbar: 2,
};

export interface SellerEligibilityResult {
  eligible: boolean;
  reason: string;
}

export interface TradeGuardrailDecision {
  status: "APPROVED" | "NEEDS_HUMAN_APPROVAL" | "REJECTED";
  reason: string;
  checks: {
    minWinRatePassed: boolean;
    maxCapPassed: boolean;
    slippagePassed: boolean;
    humanApproved: boolean;
  };
}

/**
 * Deterministic eligibility gate on resolved Sepolia ENS records.
 * Protects buyer agents from PRUNED cheaters or unverified sellers.
 */
export function evaluateSellerEligibility(
  profile: EnsAgentProfile,
  policy: TradeGuardrailPolicy
): SellerEligibilityResult {
  if (profile.status === "PRUNED") {
    return {
      eligible: false,
      reason: `Status is PRUNED on ENS (cheatCount=${profile.cheatCount}, verified=${profile.verifiedWinRate ?? 0}%)`,
    };
  }
  if (profile.cheatCount > 0) {
    return {
      eligible: false,
      reason: `Has ${profile.cheatCount} caught cheat attempt(s) on Hedera HCS`,
    };
  }
  if (profile.status !== "ACTIVE" || profile.verifiedWinRate == null) {
    return { eligible: false, reason: "Missing active status or directional accuracy on ENS" };
  }
  const verified = profile.verifiedWinRate;
  if (verified < policy.minVerifiedWinRate) {
    return {
      eligible: false,
      reason: `Verified win rate ${verified}% < required ${policy.minVerifiedWinRate}%`,
    };
  }
  if (!profile.endpoint) {
    return { eligible: false, reason: "Missing ai.endpoint text record on ENS" };
  }
  return {
    eligible: true,
    reason: `Verified ${verified}% >= ${policy.minVerifiedWinRate}%, 0 cheats, status ACTIVE`,
  };
}

/**
 * Deterministic financial guardrail engine — enforces hard caps, slippage bounds,
 * and human-in-the-loop approval regardless of LLM output.
 */
export function evaluateTradeGuardrails(params: {
  pair: MarketPair;
  tradeAmount: number;
  sellerVerifiedWinRate: number;
  estimatedSlippagePct: number | undefined;
  policy: TradeGuardrailPolicy;
  humanApproved: boolean;
}): TradeGuardrailDecision {
  const isEthPair = params.pair === "ETH/USDC";
  const maxCap = isEthPair ? params.policy.maxTradeUsdc : params.policy.maxTradeHbar;
  const approvalThreshold = isEthPair
    ? params.policy.humanApprovalThresholdUsdc
    : params.policy.humanApprovalThresholdHbar;
  const unit = isEthPair ? "USDC" : "HBAR";

  const minWinRatePassed =
    params.sellerVerifiedWinRate >= params.policy.minVerifiedWinRate;
  const maxCapPassed =
    Number.isFinite(params.tradeAmount) &&
    params.tradeAmount > 0 &&
    params.tradeAmount <= maxCap;
  const slippagePassed = params.estimatedSlippagePct !== undefined && params.estimatedSlippagePct <= params.policy.maxSlippagePct;

  if (!minWinRatePassed) {
    return {
      status: "REJECTED",
      reason: `Seller verified win rate ${params.sellerVerifiedWinRate}% is below ${params.policy.minVerifiedWinRate}% guardrail`,
      checks: {
        minWinRatePassed: false,
        maxCapPassed,
        slippagePassed,
        humanApproved: params.humanApproved,
      },
    };
  }

  if (!maxCapPassed) {
    return {
      status: "REJECTED",
      reason: `Requested ${params.tradeAmount} ${unit} exceeds hard max cap of ${maxCap} ${unit}`,
      checks: {
        minWinRatePassed,
        maxCapPassed: false,
        slippagePassed,
        humanApproved: params.humanApproved,
      },
    };
  }

  if (params.estimatedSlippagePct !== undefined && !slippagePassed) {
    return {
      status: "REJECTED",
      reason: `Estimated price impact ${params.estimatedSlippagePct}% exceeds max slippage ${params.policy.maxSlippagePct}%`,
      checks: {
        minWinRatePassed,
        maxCapPassed,
        slippagePassed: false,
        humanApproved: params.humanApproved,
      },
    };
  }

  if (params.tradeAmount > approvalThreshold && !params.humanApproved) {
    return {
      status: "NEEDS_HUMAN_APPROVAL",
      reason: `Trade size ${params.tradeAmount} ${unit} exceeds human-approval threshold (${approvalThreshold} ${unit}). Waiting for owner approval.`,
      checks: {
        minWinRatePassed: true,
        maxCapPassed: true,
        slippagePassed,
        humanApproved: false,
      },
    };
  }

  return {
    status: "APPROVED",
    reason: params.estimatedSlippagePct === undefined
      ? `Budget and approval checks passed for ${params.tradeAmount} ${unit}. Uniswap will check the execution quote.`
      : `All deterministic guardrails passed (${params.tradeAmount} ${unit}, impact ${params.estimatedSlippagePct}%)`,
    checks: {
      minWinRatePassed: true,
      maxCapPassed: true,
      slippagePassed,
      humanApproved: true,
    },
  };
}
