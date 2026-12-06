export type MarketPair = "HBAR/SAUCE" | "ETH/USDC";

export type VenuePreference =
  | "AUTO"
  | "SAUCERSWAP_HEDERA"
  | "UNISWAP_BASE_SEPOLIA"
  | "BOTH";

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

export interface EnsProfile {
  sellerId: string;
  ensName: string;
  resolvedAddress: string | null;
  resolverAddress: string | null;
  capabilities: string | null;
  endpoint: string | null;
  hcsTopic: string | null;
  priceHbar: number | null;
  claimedWinRate: number | null;
  verifiedWinRate: number | null;
  cheatCount: number;
  status: "ACTIVE" | "PRUNED";
  paymentPreference: string | null;
  erc8004Ref: string | null;
  reputationSource?: string | null;
  ensAppUrl: string;
}

export interface GradedWindow {
  windowId: string;
  sellerId: string;
  ensName?: string;
  pair: string;
  windowStartIso: string;
  windowEndIso: string;
  windowStartMs?: number;
  windowEndMs?: number;
  startPriceUsd: number | null;
  endPriceUsd: number | null;
  actualMovePct: number | null;
  actualDirection: string | null;
  predictedDirection: string | null;
  targetMovePct?: number | null;
  salt?: string | null;
  commitmentHash?: string;
  commitmentFormat?: "v1-pipe" | "v2-canonical-json";
  commitConsensusTimestamp?: string | null;
  priceSource?: string | null;
  verdict: string;
  reason: string;
  commitSequenceNumber: number;
  commitConsensusIso: string;
  revealSequenceNumber: number | null;
  hashScanTopicUrl: string;
}

export interface SellerRow {
  sellerId: string;
  ensName: string;
  displayName: string;
  claimedWinRate: number;
  verifiedWinRate: number;
  totalGraded: number;
  wins: number;
  losses: number;
  hiddenLosses: number;
  cheatCount: number;
  status: "ACTIVE" | "PRUNED";
  hcsTopicId: string;
  hashScanTopicUrl: string;
  history: GradedWindow[];
  ens: EnsProfile | null;
}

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
  signalDirection: "UP" | "DOWN";
  pair: MarketPair;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  amountInFormatted: string;
  expectedOutFormatted: string;
  minOutEnforced?: string;
  blockNumberOrTxId: string;
  explorerUrl: string;
}

export interface MarketplaceState {
  ok: boolean;
  parentEns: string;
  parentEnsUrl: string;
  hcsTopicId: string;
  hashScanTopicUrl: string;
  payToAccount: string;
  wallets?: WalletBalancesSnapshot;
  sellers: SellerRow[];
}

export interface BuyerStep {
  step: string;
  detail: string;
  timestampIso: string;
  txUrl?: string;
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
  steps: BuyerStep[];
}

export interface ChatPolicyContext {
  pair: MarketPair;
  venuePreference: VenuePreference;
  minVerifiedWinRate: number;
  tradeAmount: number;
  humanApprovalThreshold: number;
  maxTradeCap: number;
}

export interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  timestampIso: string;
  operation?: AgentTaskOperation;
  isStreaming?: boolean;
  steps?: BuyerStep[];
  task?: AgentTaskRecord;
  error?: string;
}

export interface SuggestedOperationChip {
  id: string;
  label: string;
  subtitle: string;
  prompt: string;
  actionHint: AgentTaskOperation;
  accent: "sky" | "rose" | "purple" | "emerald" | "amber" | "pink";
  contextOverrides?: Partial<ChatPolicyContext & { humanApproved?: boolean }>;
}
