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
  stage?: "INTENT" | "RESULT";
  decisionId?: string;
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
  swapTxUrl?: string;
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

export interface UniswapQuoteResult {
  chainId: number;
  source: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA" | "ETHEREUM_MAINNET";
  tokenIn: string;
  tokenOut: string;
  amountInWei: string;
  amountOutRaw: string;
  ethPriceUsd: number;
  routing: string;
  priceImpactPct: number | null;
  permitData: {
    domain: Record<string, unknown>;
    types: Record<string, Array<{ name: string; type: string }>>;
    values: Record<string, unknown>;
  } | null;
  rawQuote: unknown;
  fetchedAtIso: string;
}

export interface UniswapSwapResult {
  txHash: string;
  baseScanTxUrl: string;
  network?: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA";
  blockNumber: string;
  chainId: number;
  tokenIn: string;
  tokenOut: string;
  tokenInSymbol?: string;
  tokenOutSymbol?: string;
  amountInRaw: string;
  amountInFormatted?: string;
  expectedOutRaw: string;
  expectedOutFormatted?: string;
  routing: string;
}

export type WindowVerdict =
  | "WIN"
  | "LOSS"
  | "UNGRADABLE"
  | "NEUTRAL"
  | "AUTO_LOSS_NO_REVEAL"
  | "CHEATER_BACKDATED"
  | "CHEATER_TAMPERED"
  | "PENDING";

export interface WindowPriceSnapshot {
  windowId: string;
  pair: MarketPair;
  windowStartMs: number;
  windowEndMs: number;
  startCapturedAtIso?: string;
  endCapturedAtIso?: string;
  startPriceUsd: number;
  endPriceUsd?: number;
  priceSource: string;
}

export interface GradedWindowRecord {
  windowId: string;
  sellerId: SellerId;
  ensName: string;
  pair: MarketPair;
  windowStartIso: string;
  windowEndIso: string;
  windowStartMs?: number;
  windowEndMs?: number;
  startPriceUsd: number | null;
  endPriceUsd: number | null;
  actualMovePct: number | null;
  actualDirection: Direction | "FLAT" | null;
  predictedDirection: Direction | null;
  targetMovePct?: number | null;
  salt?: string | null;
  commitmentHash?: string;
  commitmentFormat?: "v1-pipe" | "v2-canonical-json";
  commitConsensusTimestamp?: string | null;
  priceSource?: string | null;
  verdict: WindowVerdict;
  reason: string;
  commitSequenceNumber: number;
  commitConsensusIso: string;
  revealSequenceNumber: number | null;
  hashScanTopicUrl: string;
}

export interface SellerScoreSummary {
  sellerId: SellerId;
  ensName: string;
  displayName: string;
  claimedWinRate: number;
  verifiedWinRate: number;
  totalGraded: number;
  wins: number;
  losses: number;
  hiddenLosses: number;
  cheatCount: number;
  status: SellerStatus;
  hcsTopicId: string;
  hashScanTopicUrl: string;
  history: GradedWindowRecord[];
}

export type VenuePreference = "AUTO" | "UNISWAP_BASE_SEPOLIA" | "SAUCERSWAP_HEDERA" | "BOTH";

export interface BuyerAgentStep {
  step: string;
  detail: string;
  timestampIso: string;
  txUrl?: string;
}

export type AgentTaskOperation =
  | "BUYER_TRADE"
  | "AUDIT_MARKETPLACE"
  | "SIMULATE_CHEATER"
  | "RUN_GRADED_ROUND"
  | "AGENT_QA";

export type AgentTaskStatus =
  | "RUNNING"
  | "NEEDS_HUMAN_APPROVAL"
  | "EXECUTED"
  | "ABORTED_NO_TRUSTED_SELLER"
  | "REJECTED_BY_GUARDRAIL"
  | "COMPLETED"
  | "FAILED";

export interface WalletBalancesSnapshot {
  capturedAtIso: string;
  baseSepolia?: {
    address: string;
    ethFormatted: string;
    usdcFormatted: string;
    wethFormatted: string;
  };
  hederaTestnet?: {
    accountId: string;
    hbarFormatted: string;
    sauceFormatted: string;
  };
}

export interface PolicyCheckItem {
  label: string;
  passed: boolean;
  detail: string;
}

export interface ExecutionReceiptDetails {
  network: string;
  venue: string;
  routerAddressOrId: string;
  signalDirection: Direction;
  pair: MarketPair;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  amountInFormatted: string;
  expectedOutFormatted: string;
  minOutEnforced?: string;
  blockNumberOrTxId: string;
  explorerUrl: string;
}

export interface AgentTaskRecord {
  taskId: string;
  decisionId?: string;
  operation: AgentTaskOperation;
  prompt: string;
  createdAtIso: string;
  updatedAtIso: string;
  durationMs?: number;
  status: AgentTaskStatus;
  summary: string;
  groqReasoning?: string;
  pair?: MarketPair;
  tradeAmount?: number;
  venuePreference?: VenuePreference;
  selectedSeller?: string | null;
  rejectedSellers?: Array<{ ensName: string; reason: string }>;
  x402TxUrl?: string | null;
  saucerSwapTxUrl?: string | null;
  uniswapTxUrl?: string | null;
  decisionAuditTxUrl?: string | null;
  ensExplorerUrl?: string | null;
  hcsCommitTxUrl?: string | null;
  guardrailReason?: string;
  walletSnapshotBefore?: WalletBalancesSnapshot;
  walletSnapshotAfter?: WalletBalancesSnapshot;
  policyChecks?: PolicyCheckItem[];
  executionReceipt?: ExecutionReceiptDetails;
  humanApprovalParams?: {
    pair: MarketPair;
    tradeAmount: number;
    venuePreference: VenuePreference;
    minVerifiedWinRate: number;
    humanApprovalThreshold: number;
    maxTradeCap: number;
  };
  steps: BuyerAgentStep[];
}
