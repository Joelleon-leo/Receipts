import {
  ContractExecuteTransaction,
  Hbar,
  TokenAssociateTransaction,
} from "@hashgraph/sdk";
import { createPublicClient, encodeFunctionData, http, parseAbi } from "viem";
import { getHederaConfig } from "./config.js";
import { buildHashScanTxUrl, executeHederaTxWithRetry } from "./hcs.js";

const HEDERA_TESTNET_RPC = "https://testnet.hashio.io/api";
const MIRROR_NODE_BASE = "https://testnet.mirrornode.hedera.com/api/v1";

// Official SaucerSwap V1 Router V3 & Testnet Token IDs
export const SAUCERSWAP_TESTNET = {
  routerContractId: "0.0.19264",
  routerEvmAddress: "0x0000000000000000000000000000000000004b40" as `0x${string}`,
  whbarTokenId: "0.0.15057",
  whbarEvmAddress: "0x0000000000000000000000000000000000003aD1" as `0x${string}`,
  sauceTokenId: "0.0.1183558",
  sauceEvmAddress: "0x0000000000000000000000000000000000120f46" as `0x${string}`,
  sauceDecimals: 6,
} as const;

const SAUCERSWAP_ROUTER_ABI = parseAbi([
  "function getAmountsOut(uint amountIn, address[] path) view returns (uint[] amounts)",
  "function swapExactETHForTokens(uint amountOutMin, address[] path, address to, uint deadline) payable returns (uint[] amounts)",
]);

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
}

function getHederaRpcClient() {
  return createPublicClient({ transport: http(HEDERA_TESTNET_RPC) });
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
  const res = await fetch(`${MIRROR_NODE_BASE}/accounts/${encodeURIComponent(cfg.accountId)}`);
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
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (res.ok) {
    const body = (await res.json()) as { tokens?: Array<{ token_id: string }> };
    if ((body.tokens?.length ?? 0) > 0) {
      return false; // Already associated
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
  const refTinybars = 10_000_000n; // 0.1 HBAR reference for price impact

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
  const refOut = refAmounts[1] ?? 1n;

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
 * Executes a real HBAR -> SAUCE swap on SaucerSwap Testnet (0.0.19264) via
 * Hedera ContractExecuteTransaction, enforcing slippage protection.
 */
export async function executeSaucerSwapTrade(params: {
  amountHbar: number;
  maxSlippagePct?: number;
}): Promise<SaucerSwapTradeResult> {
  const slippagePct = params.maxSlippagePct ?? 1.0;
  await ensureSaucerSwapTokenAssociated(SAUCERSWAP_TESTNET.sauceTokenId);

  const quote = await getSaucerSwapQuote(params.amountHbar);
  if (quote.priceImpactPct > slippagePct) {
    throw new Error(
      `SaucerSwap guardrail aborted swap: price impact ${quote.priceImpactPct}% exceeds max ${slippagePct}%`
    );
  }

  const expectedOut = BigInt(quote.expectedSauceRaw);
  const slippageBps = BigInt(Math.round(slippagePct * 100));
  const amountOutMin = (expectedOut * (10_000n - slippageBps)) / 10_000n;
  const recipientEvm = await resolveOperatorEvmAddress();
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);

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
  };
}
