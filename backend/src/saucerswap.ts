import {
  AccountAllowanceApproveTransaction,
  ContractExecuteTransaction,
  ContractId,
  Hbar,
  TokenAssociateTransaction,
} from "@hashgraph/sdk";
import { createPublicClient, encodeFunctionData, http, parseAbi } from "viem";
import { fetchWithRetry, getHederaConfig } from "./config.js";
import { buildHashScanTxUrl, executeHederaTxWithRetry } from "./hcs.js";
import type { Direction } from "./types.js";

const HEDERA_TESTNET_RPC = "https://testnet.hashio.io/api";
const MIRROR_NODE_BASE = "https://testnet.mirrornode.hedera.com/api/v1";

// Official SaucerSwap V1 Router V3 & Testnet HTS Token IDs
export const SAUCERSWAP_TESTNET = {
  routerContractId: "0.0.19264",
  routerEvmAddress: "0x0000000000000000000000000000000000004b40" as `0x${string}`,
  whbarTokenId: "0.0.15058",
  whbarEvmAddress: "0x0000000000000000000000000000000000003aD2" as `0x${string}`,
  sauceTokenId: "0.0.1183558",
  sauceEvmAddress: "0x0000000000000000000000000000000000120f46" as `0x${string}`,
  sauceDecimals: 6,
} as const;

const SAUCERSWAP_ROUTER_ABI = parseAbi([
  "function getAmountsOut(uint amountIn, address[] path) view returns (uint[] amounts)",
  "function swapExactETHForTokens(uint amountOutMin, address[] path, address to, uint deadline) payable returns (uint[] amounts)",
  "function swapExactTokensForETH(uint amountIn, uint amountOutMin, address[] path, address to, uint deadline) returns (uint[] amounts)",
]);

export const HBAR_SAUCE_BENCHMARK = "SaucerSwap Mainnet V1 Router (SAUCE per HBAR)";
const mainnetQuoteClient = createPublicClient({
  transport: http("https://mainnet.hashio.io/api", { timeout: 12_000, retryCount: 1 }),
});

export async function readHbarSauceBenchmark(): Promise<number> {
  const amounts = await mainnetQuoteClient.readContract({
    // SaucerSwap V1 mainnet router 0.0.3045981, WHBAR 0.0.1456986, and SAUCE 0.0.731861.
    address: `0x${(3_045_981).toString(16).padStart(40, "0")}`,
    abi: SAUCERSWAP_ROUTER_ABI,
    functionName: "getAmountsOut",
    args: [100_000_000n, [
      `0x${(1_456_986).toString(16).padStart(40, "0")}`,
      `0x${(731_861).toString(16).padStart(40, "0")}`,
    ]],
  });
  const saucePerHbar = Number(amounts[1] ?? 0n) / 1_000_000;
  if (!Number.isFinite(saucePerHbar) || saucePerHbar <= 0) {
    throw new Error("Missing mainnet SAUCE per HBAR benchmark quote.");
  }
  return saucePerHbar;
}

export interface HederaAccountBalances {
  accountId: string;
  hbarTinybars: bigint;
  sauceRaw: bigint;
  hbarFormatted: string;
  sauceFormatted: string;
}

export interface SaucerSwapQuote {
  amountInHbar: number;
  amountInTinybars: string;
  expectedSauceRaw: string;
  expectedSauceFormatted: string;
  priceImpactPct: number;
  path: readonly [`0x${string}`, `0x${string}`];
}

export interface SaucerSwapTradeResult {
  transactionId: string;
  hashScanTxUrl: string;
  routerContractId: string;
  amountInHbar: number;
  expectedSauceFormatted: string;
  minSauceOutFormatted: string;
  priceImpactPct: number;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  amountInFormatted: string;
  expectedOutFormatted: string;
}

function getHederaRpcClient() {
  return createPublicClient({
    transport: http(HEDERA_TESTNET_RPC, { timeout: 15_000, retryCount: 2 }),
  });
}

/**
 * Queries live Hedera Testnet HBAR and SAUCE balances from Mirror Node.
 */
export async function getHederaBalances(): Promise<HederaAccountBalances> {
  const cfg = getHederaConfig();
  const res = await fetchWithRetry(
    `${MIRROR_NODE_BASE}/accounts/${encodeURIComponent(cfg.accountId)}`,
    { headers: { accept: "application/json" } }
  );
  if (!res.ok) {
    throw new Error(`Mirror Node balance check failed (${res.status})`);
  }
  const data = (await res.json()) as {
    balance?: {
      balance?: number;
      tokens?: Array<{ token_id: string; balance: number }>;
    };
  };
  const hbarTinybars = BigInt(data.balance?.balance ?? 0);
  const sauceToken = data.balance?.tokens?.find(
    (t) => t.token_id === SAUCERSWAP_TESTNET.sauceTokenId
  );
  const sauceRaw = BigInt(sauceToken?.balance ?? 0);

  return {
    accountId: cfg.accountId,
    hbarTinybars,
    sauceRaw,
    hbarFormatted: (Number(hbarTinybars) / 1e8).toFixed(4),
    sauceFormatted: (Number(sauceRaw) / 10 ** SAUCERSWAP_TESTNET.sauceDecimals).toFixed(4),
  };
}

/**
 * Resolves the Hedera operator account's EVM address from Mirror Node so swap
 * proceeds land directly in our Hedera testnet account.
 */
async function resolveOperatorEvmAddress(): Promise<`0x${string}`> {
  const cfg = getHederaConfig();
  if (cfg.evmAddress && cfg.evmAddress.startsWith("0x")) {
    return cfg.evmAddress as `0x${string}`;
  }
  const res = await fetchWithRetry(
    `${MIRROR_NODE_BASE}/accounts/${encodeURIComponent(cfg.accountId)}`
  );
  if (!res.ok) {
    throw new Error(`Failed to look up Hedera EVM address (${res.status})`);
  }
  const data = (await res.json()) as { evm_address?: string };
  if (!data.evm_address) {
    throw new Error(`Account ${cfg.accountId} has no evm_address on Mirror Node.`);
  }
  return data.evm_address as `0x${string}`;
}

/**
 * Ensures the target HTS token (e.g. SAUCE 0.0.1183558) is associated with the
 * operator account before swapping, avoiding TOKEN_NOT_ASSOCIATED_TO_ACCOUNT.
 */
export async function ensureSaucerSwapTokenAssociated(
  tokenId: string = SAUCERSWAP_TESTNET.sauceTokenId
): Promise<boolean> {
  const cfg = getHederaConfig();
  const url = `${MIRROR_NODE_BASE}/accounts/${encodeURIComponent(cfg.accountId)}/tokens?token.id=${encodeURIComponent(tokenId)}`;
  const res = await fetchWithRetry(url, { headers: { accept: "application/json" } });
  if (res.ok) {
    const body = (await res.json()) as { tokens?: Array<{ token_id: string }> };
    if ((body.tokens?.length ?? 0) > 0) {
      return false;
    }
  }

  try {
    await executeHederaTxWithRetry(
      () =>
        new TokenAssociateTransaction({
          accountId: cfg.accountId,
          tokenIds: [tokenId],
        })
    );
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("TOKEN_ALREADY_ASSOCIATED_TO_ACCOUNT")) {
      return false;
    }
    throw err;
  }
}

/**
 * Queries real-time SaucerSwap Testnet pool liquidity via getAmountsOut and
 * estimates price impact relative to a 0.1 HBAR baseline quote.
 */
export async function getSaucerSwapQuote(amountHbar: number): Promise<SaucerSwapQuote> {
  if (!Number.isFinite(amountHbar) || amountHbar <= 0) {
    throw new Error(`Invalid SaucerSwap amountHbar: ${amountHbar}`);
  }
  const rpc = getHederaRpcClient();
  const path: [`0x${string}`, `0x${string}`] = [
    SAUCERSWAP_TESTNET.whbarEvmAddress,
    SAUCERSWAP_TESTNET.sauceEvmAddress,
  ];
  const amountTinybars = BigInt(Math.round(amountHbar * 100_000_000));
  const refTinybars = 10_000_000n;

  const [amounts, refAmounts] = await Promise.all([
    rpc.readContract({
      address: SAUCERSWAP_TESTNET.routerEvmAddress,
      abi: SAUCERSWAP_ROUTER_ABI,
      functionName: "getAmountsOut",
      args: [amountTinybars, path],
    }),
    rpc.readContract({
      address: SAUCERSWAP_TESTNET.routerEvmAddress,
      abi: SAUCERSWAP_ROUTER_ABI,
      functionName: "getAmountsOut",
      args: [refTinybars, path],
    }),
  ]);

  const outRaw = amounts[1] ?? 0n;
  const refOut = refAmounts[1] ?? 0n;
  if (outRaw <= 0n || refOut <= 0n) throw new Error("SaucerSwap returned an incomplete quote.");

  const actualRate = Number(outRaw) / Number(amountTinybars);
  const spotRate = Number(refOut) / Number(refTinybars);
  const impactPct =
    spotRate > 0 ? Math.max(0, Number((((spotRate - actualRate) / spotRate) * 100).toFixed(3))) : 0;

  return {
    amountInHbar: amountHbar,
    amountInTinybars: amountTinybars.toString(),
    expectedSauceRaw: outRaw.toString(),
    expectedSauceFormatted: (Number(outRaw) / 10 ** SAUCERSWAP_TESTNET.sauceDecimals).toFixed(4),
    priceImpactPct: impactPct,
    path,
  };
}

/**
 * Executes a real signal-aligned, balance-aware trade on SaucerSwap Testnet (0.0.19264):
 *   - If signal predicts UP (HBAR growing) AND wallet holds enough SAUCE, rotates SAUCE -> HBAR.
 *   - Otherwise spends held HBAR -> buys SAUCE via swapExactETHForTokens.
 */
export async function executeSaucerSwapTrade(params: {
  amountHbar: number;
  signalDirection?: Direction;
  maxSlippagePct?: number;
}): Promise<SaucerSwapTradeResult> {
  const slippagePct = params.maxSlippagePct ?? 1.0;
  await ensureSaucerSwapTokenAssociated(SAUCERSWAP_TESTNET.sauceTokenId);

  const [balances, quote] = await Promise.all([
    getHederaBalances(),
    getSaucerSwapQuote(params.amountHbar),
  ]);

  if (quote.priceImpactPct > slippagePct) {
    throw new Error(
      `SaucerSwap guardrail aborted swap: price impact ${quote.priceImpactPct}% exceeds max ${slippagePct}%`
    );
  }

  const slippageBps = BigInt(Math.round(slippagePct * 100));
  const recipientEvm = await resolveOperatorEvmAddress();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);

  // If signal is UP (HBAR appreciates) and wallet holds enough SAUCE, rotate SAUCE -> HBAR
  const sauceNeededForReverse = BigInt(quote.expectedSauceRaw);
  if (
    params.signalDirection === "UP" &&
    sauceNeededForReverse > 0n &&
    balances.sauceRaw >= sauceNeededForReverse
  ) {
    try {
      const cfg = getHederaConfig();
      const rpc = getHederaRpcClient();
      const reversePath: [`0x${string}`, `0x${string}`] = [
        SAUCERSWAP_TESTNET.sauceEvmAddress,
        SAUCERSWAP_TESTNET.whbarEvmAddress,
      ];
      const reverseOut = await rpc.readContract({
        address: SAUCERSWAP_TESTNET.routerEvmAddress,
        abi: SAUCERSWAP_ROUTER_ABI,
        functionName: "getAmountsOut",
        args: [sauceNeededForReverse, reversePath],
      });
      const expectedTinybarsOut = reverseOut[1] ?? 0n;
      const minHbarOutTinybars = (expectedTinybarsOut * (10_000n - slippageBps)) / 10_000n;

      await executeHederaTxWithRetry(() =>
        new AccountAllowanceApproveTransaction().approveTokenAllowance(
          SAUCERSWAP_TESTNET.sauceTokenId,
          cfg.accountId,
          ContractId.fromString(SAUCERSWAP_TESTNET.routerContractId),
          Number(sauceNeededForReverse)
        )
      );

      const calldataHex = encodeFunctionData({
        abi: SAUCERSWAP_ROUTER_ABI,
        functionName: "swapExactTokensForETH",
        args: [sauceNeededForReverse, minHbarOutTinybars, reversePath, recipientEvm, deadline],
      });
      const calldataBytes = Uint8Array.from(Buffer.from(calldataHex.slice(2), "hex"));

      const { transactionId, receipt } = await executeHederaTxWithRetry(() =>
        new ContractExecuteTransaction()
          .setContractId(SAUCERSWAP_TESTNET.routerContractId)
          .setGas(550_000)
          .setFunctionParameters(calldataBytes)
      );
      if (receipt.status.toString() === "SUCCESS") {
        const sauceInFmt = (
          Number(sauceNeededForReverse) /
          10 ** SAUCERSWAP_TESTNET.sauceDecimals
        ).toFixed(4);
        const hbarOutFmt = (Number(expectedTinybarsOut) / 1e8).toFixed(4);
        return {
          transactionId,
          hashScanTxUrl: buildHashScanTxUrl(transactionId),
          routerContractId: SAUCERSWAP_TESTNET.routerContractId,
          amountInHbar: Number(hbarOutFmt),
          expectedSauceFormatted: sauceInFmt,
          minSauceOutFormatted: (Number(minHbarOutTinybars) / 1e8).toFixed(4),
          priceImpactPct: quote.priceImpactPct,
          tokenInSymbol: "SAUCE",
          tokenOutSymbol: "HBAR",
          amountInFormatted: sauceInFmt,
          expectedOutFormatted: hbarOutFmt,
        };
      }
    } catch (cause) {
      throw new Error("SAUCE to HBAR swap failed", { cause });
    }
  }

  if (params.signalDirection === "UP") throw new Error("Cannot complete SAUCE to HBAR rotation with the available balance and route.");

  // DOWN: spend held HBAR -> buy SAUCE
  const expectedOut = BigInt(quote.expectedSauceRaw);
  const amountOutMin = (expectedOut * (10_000n - slippageBps)) / 10_000n;

  const calldataHex = encodeFunctionData({
    abi: SAUCERSWAP_ROUTER_ABI,
    functionName: "swapExactETHForTokens",
    args: [amountOutMin, [...quote.path], recipientEvm, deadline],
  });
  const calldataBytes = Uint8Array.from(Buffer.from(calldataHex.slice(2), "hex"));

  const { transactionId, receipt } = await executeHederaTxWithRetry(() =>
    new ContractExecuteTransaction()
      .setContractId(SAUCERSWAP_TESTNET.routerContractId)
      .setGas(450_000)
      .setPayableAmount(new Hbar(params.amountHbar))
      .setFunctionParameters(calldataBytes)
  );
  if (receipt.status.toString() !== "SUCCESS") {
    throw new Error(`SaucerSwap swap failed with status ${receipt.status.toString()}`);
  }

  return {
    transactionId,
    hashScanTxUrl: buildHashScanTxUrl(transactionId),
    routerContractId: SAUCERSWAP_TESTNET.routerContractId,
    amountInHbar: params.amountHbar,
    expectedSauceFormatted: quote.expectedSauceFormatted,
    minSauceOutFormatted: (
      Number(amountOutMin) /
      10 ** SAUCERSWAP_TESTNET.sauceDecimals
    ).toFixed(4),
    priceImpactPct: quote.priceImpactPct,
    tokenInSymbol: "HBAR",
    tokenOutSymbol: "SAUCE",
    amountInFormatted: String(params.amountHbar),
    expectedOutFormatted: quote.expectedSauceFormatted,
  };
}
