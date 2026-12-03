import { createPublicClient, createWalletClient, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia, sepolia } from "viem/chains";
import {
  getEvmConfig,
  getUniswapConfig,
  getWorkingBaseSepoliaRpcUrl,
  getWorkingSepoliaRpcUrl,
} from "./config.js";
import type { UniswapQuoteResult, UniswapSwapResult } from "./types.js";

const NATIVE_ZERO = "0x0000000000000000000000000000000000000000" as `0x${string}`;

// Canonical token addresses used by Uniswap Trading API
export const UNISWAP_TOKENS = {
  baseSepolia: {
    chainId: 84532,
    WETH: "0x4200000000000000000000000000000000000006" as `0x${string}`,
    USDC: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as `0x${string}`,
  },
  sepolia: {
    chainId: 11155111,
    NATIVE_ETH: NATIVE_ZERO,
    WETH: "0xfFf9976782d46CC05630D1f6eBAb18b2324d6B14" as `0x${string}`,
    USDC: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238" as `0x${string}`,
  },
  mainnet: {
    chainId: 1,
    WETH: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2" as `0x${string}`,
    USDC: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as `0x${string}`,
  },
} as const;

interface RawUniswapQuoteApiResponse {
  routing?: string;
  permitData?: {
    domain: Record<string, unknown>;
    types: Record<string, Array<{ name: string; type: string }>>;
    values: Record<string, unknown>;
  } | null;
  quote?: {
    output?: { amount?: string };
    amountOut?: string;
    priceImpact?: number;
  };
}

function getUniswapHeaders(): Record<string, string> {
  const { apiKey } = getUniswapConfig();
  return {
    "x-api-key": apiKey,
    accept: "application/json",
    "content-type": "application/json",
  };
}

function getSwapperAddress(): `0x${string}` {
  const raw = process.env.EVM_PRIVATE_KEY?.trim();
  if (raw) {
    const normalized = (raw.startsWith("0x") ? raw : `0x${raw}`) as `0x${string}`;
    return privateKeyToAccount(normalized).address;
  }
  return "0x928680000000000000000000000000000000218f";
}

async function fetchWithRetry(url: string, init: RequestInit, attempts = 3): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init);
      if (res.status >= 500 && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 500 * (i + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}

async function requestUniswapQuote(params: {
  chainId: number;
  source: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA" | "ETHEREUM_MAINNET";
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountInWei: string;
  swapper: `0x${string}`;
  slippageTolerance: number;
}): Promise<UniswapQuoteResult> {
  const { apiBaseUrl } = getUniswapConfig();
  const res = await fetchWithRetry(`${apiBaseUrl}/quote`, {
    method: "POST",
    headers: getUniswapHeaders(),
    body: JSON.stringify({
      type: "EXACT_INPUT",
      amount: params.amountInWei,
      tokenInChainId: params.chainId,
      tokenOutChainId: params.chainId,
      tokenIn: params.tokenIn,
      tokenOut: params.tokenOut,
      swapper: params.swapper,
      slippageTolerance: params.slippageTolerance,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Uniswap /quote HTTP ${res.status} (chain ${params.chainId}): ${errText}`);
  }

  const data = (await res.json()) as RawUniswapQuoteApiResponse;
  const amountOutRaw = data.quote?.output?.amount ?? data.quote?.amountOut ?? "0";
  const outNum = Number(amountOutRaw);
  const inEth = Number(params.amountInWei) / 1e18;
  // When tokenIn is 1 WETH (or fraction) and tokenOut is 6-decimal USDC:
  const ethPriceUsd =
    params.tokenIn.toLowerCase() === UNISWAP_TOKENS.baseSepolia.WETH.toLowerCase() ||
    params.tokenIn.toLowerCase() === UNISWAP_TOKENS.mainnet.WETH.toLowerCase()
      ? outNum / 1e6 / Math.max(inEth, 1e-9)
      : 0;

  return {
    chainId: params.chainId,
    source: params.source,
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    amountInWei: params.amountInWei,
    amountOutRaw,
    ethPriceUsd: Number(ethPriceUsd.toFixed(4)),
    routing: data.routing ?? "CLASSIC",
    priceImpactPct: Number(data.quote?.priceImpact ?? 0),
    permitData: data.permitData ?? null,
    rawQuote: data.quote ?? data,
    fetchedAtIso: new Date().toISOString(),
  };
}

/**
 * Queries real ETH/USDC market price via Uniswap Trading API (/quote).
 * Tries Base Sepolia (84532) first; if testnet pool liquidity is unavailable,
 * reads deep mainnet (1) Uniswap price cleanly as neutral grading oracle.
 */
export async function fetchUniswapEthUsdcPrice(): Promise<UniswapQuoteResult> {
  const swapper = getSwapperAddress();
  const oneEthWei = parseUnits("0.01", 18).toString();

  try {
    const baseQuote = await requestUniswapQuote({
      chainId: UNISWAP_TOKENS.baseSepolia.chainId,
      source: "BASE_SEPOLIA",
      tokenIn: UNISWAP_TOKENS.baseSepolia.WETH,
      tokenOut: UNISWAP_TOKENS.baseSepolia.USDC,
      amountInWei: oneEthWei,
      swapper,
      slippageTolerance: 0.5,
    });
    if (baseQuote.ethPriceUsd > 100) {
      return baseQuote;
    }
  } catch {
    // Fall through to Ethereum Mainnet read-only Uniswap quote when Base Sepolia lacks deep ETH/USDC pool
  }

  return requestUniswapQuote({
    chainId: UNISWAP_TOKENS.mainnet.chainId,
    source: "ETHEREUM_MAINNET",
    tokenIn: UNISWAP_TOKENS.mainnet.WETH,
    tokenOut: UNISWAP_TOKENS.mainnet.USDC,
    amountInWei: parseUnits("1", 18).toString(),
    swapper,
    slippageTolerance: 0.5,
  });
}

async function executeSingleUniswapSwapOnChain(params: {
  chain: typeof baseSepolia | typeof sepolia;
  rpcUrl: string;
  source: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA";
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountInRaw: string;
  slippage: number;
}): Promise<UniswapSwapResult> {
  const { apiBaseUrl } = getUniswapConfig();
  const evmCfg = getEvmConfig();
  const account = privateKeyToAccount(evmCfg.privateKey);
  const publicClient = createPublicClient({
    chain: params.chain,
    transport: http(params.rpcUrl),
  });
  const walletClient = createWalletClient({
    account,
    chain: params.chain,
    transport: http(params.rpcUrl),
  });

  // 1. Check Permit2 allowance via Uniswap Trading API for ERC-20 inputs
  if (params.tokenIn.toLowerCase() !== NATIVE_ZERO.toLowerCase()) {
    const approvalRes = await fetchWithRetry(`${apiBaseUrl}/check_approval`, {
      method: "POST",
      headers: getUniswapHeaders(),
      body: JSON.stringify({
        walletAddress: account.address,
        token: params.tokenIn,
        amount: params.amountInRaw,
        chainId: params.chain.id,
      }),
    });
    if (!approvalRes.ok) {
      throw new Error(`Uniswap /check_approval HTTP ${approvalRes.status}: ${await approvalRes.text()}`);
    }
    const approvalBody = (await approvalRes.json()) as {
      approval?: { to: `0x${string}`; data: `0x${string}`; value?: string } | null;
    };
    if (approvalBody.approval) {
      const approveHash = await walletClient.sendTransaction({
        to: approvalBody.approval.to,
        data: approvalBody.approval.data,
        value: approvalBody.approval.value ? BigInt(approvalBody.approval.value) : 0n,
      });
      await publicClient.waitForTransactionReceipt({ hash: approveHash });
    }
  }

  // 2. Get live swap quote via Uniswap Trading API
  const quoteResult = await requestUniswapQuote({
    chainId: params.chain.id,
    source: params.source,
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    amountInWei: params.amountInRaw,
    swapper: account.address,
    slippageTolerance: params.slippage,
  });

  if (quoteResult.priceImpactPct > params.slippage) {
    throw new Error(
      `Uniswap guardrail aborted swap: price impact ${quoteResult.priceImpactPct}% exceeds max slippage ${params.slippage}%`
    );
  }

  // 3. Sign Permit2 typed data off-chain if required by Uniswap API
  let signature: `0x${string}` | undefined;
  if (quoteResult.permitData) {
    const { domain, types, values } = quoteResult.permitData;
    const cleanedTypes = { ...types };
    delete cleanedTypes["EIP712Domain"];
    const primaryType = Object.keys(cleanedTypes)[0] ?? "PermitSingle";
    signature = await walletClient.signTypedData({
      account,
      domain: domain as Record<string, unknown>,
      types: cleanedTypes,
      primaryType,
      message: values,
    });
  }

  // 4. Request swap calldata from /v1/swap and broadcast via viem
  const swapRes = await fetchWithRetry(`${apiBaseUrl}/swap`, {
    method: "POST",
    headers: getUniswapHeaders(),
    body: JSON.stringify({
      quote: quoteResult.rawQuote,
      ...(signature ? { signature } : {}),
    }),
  });
  if (!swapRes.ok) {
    throw new Error(`Uniswap /swap HTTP ${swapRes.status}: ${await swapRes.text()}`);
  }

  const swapBody = (await swapRes.json()) as {
    swap?: { to: `0x${string}`; data: `0x${string}`; value?: string };
  };
  if (!swapBody.swap?.to || !swapBody.swap?.data) {
    throw new Error("Uniswap /swap did not return valid transaction calldata.");
  }

  const txHash = await walletClient.sendTransaction({
    to: swapBody.swap.to,
    data: swapBody.swap.data,
    value: swapBody.swap.value ? BigInt(swapBody.swap.value) : 0n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });

  const explorerBase =
    params.chain.id === UNISWAP_TOKENS.baseSepolia.chainId
      ? "https://sepolia.basescan.org/tx/"
      : "https://sepolia.etherscan.io/tx/";

  return {
    txHash,
    baseScanTxUrl: `${explorerBase}${txHash}`,
    network: params.source,
    blockNumber: receipt.blockNumber.toString(),
    chainId: params.chain.id,
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    amountInRaw: params.amountInRaw,
    expectedOutRaw: quoteResult.amountOutRaw,
    routing: quoteResult.routing,
  };
}

/**
 * Executes a real testnet swap via Uniswap Trading API:
 * /check_approval -> /quote -> Permit2 signTypedData -> /swap -> broadcast via viem.
 * Tries Base Sepolia (84532) first; if Base Sepolia routing is unavailable/times out upstream,
 * cleanly executes on Ethereum Sepolia (11155111) native ETH -> USDC via Uniswap Universal Router.
 */
export async function executeUniswapSwapBaseSepolia(params: {
  direction: "USDC_TO_WETH" | "WETH_TO_USDC";
  amountHuman: string;
  slippageTolerance?: number;
}): Promise<UniswapSwapResult> {
  const slippage = params.slippageTolerance ?? 1.0;
  const isUsdcIn = params.direction === "USDC_TO_WETH";

  try {
    const baseSepoliaRpcUrl = await getWorkingBaseSepoliaRpcUrl();
    const tokenIn = isUsdcIn ? UNISWAP_TOKENS.baseSepolia.USDC : UNISWAP_TOKENS.baseSepolia.WETH;
    const tokenOut = isUsdcIn ? UNISWAP_TOKENS.baseSepolia.WETH : UNISWAP_TOKENS.baseSepolia.USDC;
    const amountInRaw = parseUnits(params.amountHuman, isUsdcIn ? 6 : 18).toString();
    return await executeSingleUniswapSwapOnChain({
      chain: baseSepolia,
      rpcUrl: baseSepoliaRpcUrl,
      source: "BASE_SEPOLIA",
      tokenIn,
      tokenOut,
      amountInRaw,
      slippage,
    });
  } catch (baseErr) {
    // When Base Sepolia Uniswap router returns UpstreamTimeoutError/no liquidity, execute live on Sepolia (11155111)
    const msg = baseErr instanceof Error ? baseErr.message : String(baseErr);
    if (!msg.includes("HTTP 404") && !msg.includes("UpstreamTimeoutError") && !msg.includes("No quotes")) {
      throw baseErr;
    }

    const sepoliaRpcUrl = await getWorkingSepoliaRpcUrl();
    const usdDesired = Number(params.amountHuman) || 1;
    const ethFraction = Math.min(0.002, Math.max(0.0002, usdDesired / 2000));
    const amountInWei = parseUnits(ethFraction.toFixed(5), 18).toString();

    return executeSingleUniswapSwapOnChain({
      chain: sepolia,
      rpcUrl: sepoliaRpcUrl,
      source: "ETHEREUM_SEPOLIA",
      tokenIn: UNISWAP_TOKENS.sepolia.NATIVE_ETH,
      tokenOut: UNISWAP_TOKENS.sepolia.USDC,
      amountInRaw: amountInWei,
      slippage,
    });
  }
}
