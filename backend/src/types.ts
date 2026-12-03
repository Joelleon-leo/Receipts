export type SellerId = "momentum" | "random" | "fakealpha";

export type MarketPair = "ETH/USDC" | "HBAR/SAUCE";

export type Direction = "UP" | "DOWN";

export type SellerStatus = "ACTIVE" | "PRUNED";

export interface SignalPrediction {
  sellerId: SellerId;
  ensName: string;
  windowId: string;
  pair: MarketPair;
  direction: Direction;
  targetMovePct: number;
  rationale: string;
  generatedAtMs: number;
}

export interface HcsCommitPayload {
  type: "COMMIT";
  version: 1;
  sellerId: SellerId;
  ensName: string;
  windowId: string;
  pair: MarketPair;
  windowStartMs: number;
  windowEndMs: number;
  /** SHA-256 hex digest of canonical `${windowId}|${pair}|${direction}|${targetMovePct}|${salt}` */
  commitmentHash: string;
  claimedWinRate: number;
}

export interface HcsRevealPayload {
  type: "REVEAL";
  version: 1;
  sellerId: SellerId;
  ensName: string;
  windowId: string;
  pair: MarketPair;
  direction: Direction;
  targetMovePct: number;
  salt: string;
  rationale: string;
}

export interface HcsAgentDecisionPayload {
  type: "AGENT_DECISION";
  version: 1;
  buyerEns: string;
  selectedSeller: string | null;
  rejectedSellers: Array<{ ensName: string; reason: string }>;
  x402TxHash?: string;
  guardrails: {
    minWinRatePassed: boolean;
    maxCapPassed: boolean;
    slippagePassed: boolean;
    humanApproved: boolean;
  };
  routedVenue: "UNISWAP_BASE_SEPOLIA" | "SAUCERSWAP_HEDERA" | "NONE";
  swapTxHash?: string;
  summary: string;
  timestampMs: number;
}

export type HcsMessagePayload =
  | HcsCommitPayload
  | HcsRevealPayload
  | HcsAgentDecisionPayload;

export interface HcsSubmitResult {
  topicId: string;
  sequenceNumber: number;
  transactionId: string;
  consensusTimestamp: string | null;
  consensusMs: number | null;
  hashScanTxUrl: string;
  hashScanTopicUrl: string;
}

export interface MirrorTopicMessage {
  sequenceNumber: number;
  consensusTimestamp: string;
  consensusMs: number;
  consensusIso: string;
  payerAccountId: string;
  rawText: string;
  parsed: HcsMessagePayload | null;
}

export interface CommitVerificationResult {
  valid: boolean;
  reason: string;
  hashMatches: boolean;
  committedBeforeWindowStart: boolean;
  commitConsensusIso: string;
  commitSequenceNumber: number;
  computedHash: string;
  expectedHash: string;
}
