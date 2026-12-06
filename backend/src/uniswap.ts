import {
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  parseAbi,
  parseUnits,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  fetchWithRetry,
  getEvmConfig,
  getUniswapConfig,
  getWorkingBaseSepoliaRpcUrl,
} from "./config.js";
import type { Direction, UniswapQuoteResult, UniswapSwapResult } from "./types.js";

const NATIVE_ZERO = "0x0000000000000000000000000000000000000000" as `0x${string}`;

// Canonical token addresses used by Uniswap Trading API & Base Sepolia V3
export const UNISWAP_TOKENS = {
  baseSepolia: {
    chainId: 84532,
    NATIVE_ETH: NATIVE_ZERO,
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

// Official Uniswap V3 deployment on Base Sepolia (84532)
export const BASE_SEPOLIA_UNISWAP_V3 = {
  factory: "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24" as `0x${string}`,
  quoterV2: "0xC5290058841028F1614F3A6F0F5816cAd0df5E27" as `0x${string}`,
  swapRouter02: "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4" as `0x${string}`,
  usdcWethPoolFee: 3000,
} as const;

const ERC20_ABI = parseAbi([
  "function balanceOf(address account) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const QUOTER_V2_ABI = parseAbi([
  "function quoteExactInputSingle((address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96)) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)",
]);

const SWAP_ROUTER_02_ABI = parseAbi([
  "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96)) payable returns (uint256 amountOut)",
]);

export interface BaseSepoliaBalances {
  address: `0x${string}`;
  ethWei: bigint;
  usdcRaw: bigint;
  wethWei: bigint;
  ethFormatted: string;
  usdcFormatted: string;
  wethFormatted: string;
}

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

async function getBaseSepoliaClients() {
  const evmCfg = getEvmConfig();
  const rpcUrl = await getWorkingBaseSepoliaRpcUrl();
  const account = privateKeyToAccount(evmCfg.privateKey);
  const publicClient = createPublicClient({
    chain: baseSepolia,
    transport: http(rpcUrl, { retryCount: 2, timeout: 15_000 }),
  });
  const walletClient = createWalletClient({
    account,
    chain: baseSepolia,
    transport: http(rpcUrl, { retryCount: 2, timeout: 15_000 }),
  });
  return { rpcUrl, account, publicClient, walletClient };
}

/**
 * Reads live wallet balances on Base Sepolia (`84532`): ETH, USDC, and WETH.
 */
export async function getBaseSepoliaBalances(): Promise<BaseSepoliaBalances> {
  const { account, publicClient } = await getBaseSepoliaClients();
  const [ethWei, usdcRaw, wethWei] = await Promise.all([
    publicClient.getBalance({ address: account.address }),
    publicClient.readContract({
      address: UNISWAP_TOKENS.baseSepolia.USDC,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account.address],
    }),
    publicClient.readContract({
      address: UNISWAP_TOKENS.baseSepolia.WETH,
      abi: ERC20_ABI,
      functionName: "balanceOf",
      args: [account.address],
    }),
  ]);

  return {
    address: account.address,
    ethWei,
    usdcRaw,
    wethWei,
    ethFormatted: Number(formatUnits(ethWei, 18)).toFixed(5),
    usdcFormatted: Number(formatUnits(usdcRaw, 6)).toFixed(2),
    wethFormatted: Number(formatUnits(wethWei, 18)).toFixed(6),
  };
}

async function requestUniswapQuote(params: {
  chainId: number;
  source: "BASE_SEPOLIA" | "ETHEREUM_SEPOLIA" | "ETHEREUM_MAINNET";
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  amountInWei: string;
  swapper: `0x${string}`;
  slippageTolerance: number;
  timeoutMs?: number;
}): Promise<UniswapQuoteResult> {
  const { apiBaseUrl } = getUniswapConfig();
  const res = await fetchWithRetry(
    `${apiBaseUrl}/quote`,
    {
      method: "POST",
      headers: getUniswapHeaders(),
      ...(params.timeoutMs ? { signal: AbortSignal.timeout(params.timeoutMs) } : {}),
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
    },
    params.timeoutMs ? 1 : 4
  );

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Uniswap /quote HTTP ${res.status} (chain ${params.chainId}): ${errText}`);
  }

  const data = (await res.json()) as RawUniswapQuoteApiResponse;
  const amountOutRaw = data.quote?.output?.amount ?? data.quote?.amountOut ?? "0";
  const outNum = Number(amountOutRaw);
  if (!Number.isFinite(outNum) || outNum <= 0) throw new Error("Uniswap returned no positive output quote.");
  const inEth = Number(params.amountInWei) / 1e18;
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
    priceImpactPct: data.quote?.priceImpact == null ? null : Number(data.quote.priceImpact),
    permitData: data.permitData ?? null,
    rawQuote: data.quote ?? data,
    fetchedAtIso: new Date().toISOString(),
  };
}

/**
 * Queries real ETH/USDC market price via Uniswap Trading API (/quote).
 * Reads deep Ethereum Mainnet (1) pool directly as fast (~0.5s) neutral grading oracle.
 */
export async function fetchUniswapEthUsdcPrice(): Promise<UniswapQuoteResult> {
  const swapper = getSwapperAddress();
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

function isTradingApiUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const name = err instanceof Error ? err.name : "";
  const lower = msg.toLowerCase();
  return (
    name === "TimeoutError" ||
    name === "AbortError" ||
    msg.includes("HTTP 404") ||
    msg.includes("UpstreamTimeoutError") ||
    msg.includes("No quotes") ||
    msg === "Uniswap execution quote omitted price impact" ||
    lower.includes("timeout") ||
    lower.includes("aborted") ||
    lower.includes("fetch failed")
  );
}

async function tryTradingApiSwapBaseSepolia(params: {
  tokenIn: `0x${string}`;
  tokenOut: `0x${string}`;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  amountInRaw: string;
  amountInFormatted: string;
  outDecimals: number;
  slippage: number;
}): Promise<UniswapSwapResult> {
  const { apiBaseUrl } = getUniswapConfig();
  const { account, publicClient, walletClient } = await getBaseSepoliaClients();

  const quoteResult = await requestUniswapQuote({
    chainId: UNISWAP_TOKENS.baseSepolia.chainId,
    source: "BASE_SEPOLIA",
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    amountInWei: params.amountInRaw,
    swapper: account.address,
    slippageTolerance: params.slippage,
    timeoutMs: 3500,
  });

  if (quoteResult.priceImpactPct == null || !Number.isFinite(quoteResult.priceImpactPct)) {
    throw new Error("Uniswap execution quote omitted price impact");
  }
  if (quoteResult.priceImpactPct > params.slippage) {
    throw new Error(`Uniswap quote impact ${quoteResult.priceImpactPct}% exceeds the ${params.slippage}% limit.`);
  }

  if (params.tokenIn.toLowerCase() !== NATIVE_ZERO.toLowerCase()) {
    const approvalRes = await fetchWithRetry(
      `${apiBaseUrl}/check_approval`,
      {
        method: "POST",
        headers: getUniswapHeaders(),
        signal: AbortSignal.timeout(3500),
        body: JSON.stringify({
          walletAddress: account.address,
          token: params.tokenIn,
          amount: params.amountInRaw,
          chainId: UNISWAP_TOKENS.baseSepolia.chainId,
        }),
      },
      1
    );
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

  return {
    txHash,
    baseScanTxUrl: `https://sepolia.basescan.org/tx/${txHash}`,
    network: "BASE_SEPOLIA",
    blockNumber: receipt.blockNumber.toString(),
    chainId: UNISWAP_TOKENS.baseSepolia.chainId,
    tokenIn: params.tokenIn,
    tokenOut: params.tokenOut,
    tokenInSymbol: params.tokenInSymbol,
    tokenOutSymbol: params.tokenOutSymbol,
    amountInRaw: params.amountInRaw,
    amountInFormatted: params.amountInFormatted,
    expectedOutRaw: quoteResult.amountOutRaw,
    expectedOutFormatted: Number(
      formatUnits(BigInt(quoteResult.amountOutRaw || "0"), params.outDecimals)
    ).toFixed(6),
    routing: quoteResult.routing,
  };
}

/**
 * Direct onchain Uniswap V3 execution on Base Sepolia (`84532`) via QuoterV2 + SwapRouter02.
 * Used when the hosted Trading API returns UpstreamTimeoutError on Base Sepolia.
 */
async function executeDirectBaseSepoliaV3Swap(params: {
  poolTokenIn: `0x${string}`;
  poolTokenOut: `0x${string}`;
  sendNativeEth: boolean;
  tokenInSymbol: string;
  tokenOutSymbol: string;
  amountInRaw: bigint;
  amountInFormatted: string;
  outDecimals: number;
  slippagePct: number;
}): Promise<UniswapSwapResult> {
  const { account, publicClient, walletClient } = await getBaseSepoliaClients();

  const quoteSim = await publicClient.simulateContract({
    address: BASE_SEPOLIA_UNISWAP_V3.quoterV2,
    abi: QUOTER_V2_ABI,
    functionName: "quoteExactInputSingle",
    args: [
      {
        tokenIn: params.poolTokenIn,
        tokenOut: params.poolTokenOut,
        amountIn: params.amountInRaw,
        fee: BASE_SEPOLIA_UNISWAP_V3.usdcWethPoolFee,
        sqrtPriceLimitX96: 0n,
      },
    ],
  });

  const expectedOut = quoteSim.result[0];
  if (expectedOut <= 0n) {
    throw new Error("Base Sepolia QuoterV2 returned zero output amount.");
  }

  // Also estimate price impact against a 1/10th reference size on the same pool
  const refAmount = params.amountInRaw / 10n > 0n ? params.amountInRaw / 10n : params.amountInRaw;
  if (refAmount < params.amountInRaw) {
    const refSim = await publicClient.simulateContract({
      address: BASE_SEPOLIA_UNISWAP_V3.quoterV2,
      abi: QUOTER_V2_ABI,
      functionName: "quoteExactInputSingle",
      args: [
        {
          tokenIn: params.poolTokenIn,
          tokenOut: params.poolTokenOut,
          amountIn: refAmount,
          fee: BASE_SEPOLIA_UNISWAP_V3.usdcWethPoolFee,
          sqrtPriceLimitX96: 0n,
        },
      ],
    });
    const actualRate = Number(expectedOut) / Number(params.amountInRaw);
    const spotRate = Number(refSim.result[0]) / Number(refAmount);
    if (spotRate <= 0) throw new Error("Uniswap pool returned no price-impact reference quote.");
    const impactPct = Math.max(0, ((spotRate - actualRate) / spotRate) * 100);
    if (impactPct > params.slippagePct) {
      throw new Error(
        `Base Sepolia pool impact ${impactPct.toFixed(2)}% exceeds max slippage ${params.slippagePct}%`
      );
    }
  }

  // Approve SwapRouter02 if spending ERC-20 (USDC or WETH)
  if (!params.sendNativeEth) {
    const allowance = await publicClient.readContract({
      address: params.poolTokenIn,
      abi: ERC20_ABI,
      functionName: "allowance",
      args: [account.address, BASE_SEPOLIA_UNISWAP_V3.swapRouter02],
    });
    if (allowance < params.amountInRaw) {
      const approveHash = await walletClient.writeContract({
        address: params.poolTokenIn,
        abi: ERC20_ABI,
        functionName: "approve",
        args: [BASE_SEPOLIA_UNISWAP_V3.swapRouter02, params.amountInRaw],
      });
      await publicClient.waitForTransactionReceipt({ hash: approveHash });
    }
  }

  const slippageBps = BigInt(Math.round(params.slippagePct * 100));
  const amountOutMin = (expectedOut * (10_000n - slippageBps)) / 10_000n;

  const txHash = await walletClient.writeContract({
    address: BASE_SEPOLIA_UNISWAP_V3.swapRouter02,
    abi: SWAP_ROUTER_02_ABI,
    functionName: "exactInputSingle",
    args: [
      {
        tokenIn: params.poolTokenIn,
        tokenOut: params.poolTokenOut,
        fee: BASE_SEPOLIA_UNISWAP_V3.usdcWethPoolFee,
        recipient: account.address,
        amountIn: params.amountInRaw,
        amountOutMinimum: amountOutMin,
        sqrtPriceLimitX96: 0n,
      },
    ],
    value: params.sendNativeEth ? params.amountInRaw : 0n,
  });

  const receipt = await publicClient.waitForTransactionReceipt({ hash: txHash });
  if (receipt.status !== "success") {
    throw new Error(`Base Sepolia Uniswap v3 swap reverted: ${txHash}`);
  }

  return {
    txHash,
    baseScanTxUrl: `https://sepolia.basescan.org/tx/${txHash}`,
    network: "BASE_SEPOLIA",
    blockNumber: receipt.blockNumber.toString(),
    chainId: UNISWAP_TOKENS.baseSepolia.chainId,
    tokenIn: params.sendNativeEth ? NATIVE_ZERO : params.poolTokenIn,
    tokenOut: params.poolTokenOut,
    tokenInSymbol: params.tokenInSymbol,
    tokenOutSymbol: params.tokenOutSymbol,
    amountInRaw: params.amountInRaw.toString(),
    amountInFormatted: params.amountInFormatted,
    expectedOutRaw: expectedOut.toString(),
    expectedOutFormatted: Number(formatUnits(expectedOut, params.outDecimals)).toFixed(6),
    routing: "UNISWAP_V3_BASE_SEPOLIA",
  };
}

/**
 * Executes a real signal-directed, balance-aware Uniswap swap strictly on Base Sepolia (84532):
 *   - Signal UP   (ETH grows higher): spends held USDC -> buys WETH.
 *   - Signal DOWN (USDC outperforms): spends held WETH or native ETH -> buys USDC.
 * Tries Uniswap Trading API on Base Sepolia first and seamlessly routes through
 * official Base Sepolia Uniswap V3 SwapRouter02 if the Trading API times out upstream.
 */
export async function executeUniswapSwapBaseSepolia(params: {
  direction?: "USDC_TO_WETH" | "WETH_TO_USDC" | "ETH_TO_USDC";
  signalDirection?: Direction;
  amountHuman: string;
  slippageTolerance?: number;
}): Promise<UniswapSwapResult> {
  const slippage = params.slippageTolerance ?? 1.0;
  const balances = await getBaseSepoliaBalances();
  const usdRequested = Number(params.amountHuman);
  if (!Number.isFinite(usdRequested) || usdRequested <= 0) throw new Error("Enter a positive USDC budget.");

  // Determine signal-driven direction: buy appreciating currency using held currency
  const wantEthLong =
    params.signalDirection === "UP" ||
    (!params.signalDirection && params.direction !== "WETH_TO_USDC" && params.direction !== "ETH_TO_USDC");

  if (wantEthLong) {
    const amountInRaw = parseUnits(usdRequested.toString(), 6);
    if (balances.usdcRaw < amountInRaw) {
      throw new Error(
        `Insufficient Base Sepolia USDC balance (${balances.usdcFormatted} USDC held, need ${usdRequested} USDC) to buy WETH on UP signal.`
      );
    }

    try {
      return await tryTradingApiSwapBaseSepolia({
        tokenIn: UNISWAP_TOKENS.baseSepolia.USDC,
        tokenOut: UNISWAP_TOKENS.baseSepolia.WETH,
        tokenInSymbol: "USDC",
        tokenOutSymbol: "WETH",
        amountInRaw: amountInRaw.toString(),
        amountInFormatted: usdRequested.toFixed(2),
        outDecimals: 18,
        slippage,
      });
    } catch (apiErr) {
      if (!isTradingApiUnavailableError(apiErr)) {
        throw apiErr;
      }
      return executeDirectBaseSepoliaV3Swap({
        poolTokenIn: UNISWAP_TOKENS.baseSepolia.USDC,
        poolTokenOut: UNISWAP_TOKENS.baseSepolia.WETH,
        sendNativeEth: false,
        tokenInSymbol: "USDC",
        tokenOutSymbol: "WETH",
        amountInRaw,
        amountInFormatted: usdRequested.toFixed(2),
        outDecimals: 18,
        slippagePct: slippage,
      });
    }
  }

  // Signal DOWN -> buy stable USDC using held WETH (if enough) or held native ETH
  const { publicClient } = await getBaseSepoliaClients();
  const budgetQuote = await publicClient.simulateContract({
    address: BASE_SEPOLIA_UNISWAP_V3.quoterV2, abi: QUOTER_V2_ABI, functionName: "quoteExactInputSingle",
    args: [{ tokenIn: UNISWAP_TOKENS.baseSepolia.USDC, tokenOut: UNISWAP_TOKENS.baseSepolia.WETH,
      amountIn: parseUnits(params.amountHuman, 6), fee: BASE_SEPOLIA_UNISWAP_V3.usdcWethPoolFee, sqrtPriceLimitX96: 0n }],
  });
  const amountEthWei = budgetQuote.result[0];
  if (amountEthWei <= 0n) throw new Error("USDC budget returned no executable ETH amount.");
  const useWeth = balances.wethWei >= amountEthWei;
  if (!useWeth && balances.ethWei <= amountEthWei) {
    throw new Error(
      `Insufficient Base Sepolia ETH/WETH (${balances.ethFormatted} ETH, ${balances.wethFormatted} WETH) to rotate into USDC.`
    );
  }

  if (useWeth) {
    try {
      return await tryTradingApiSwapBaseSepolia({
        tokenIn: UNISWAP_TOKENS.baseSepolia.WETH,
        tokenOut: UNISWAP_TOKENS.baseSepolia.USDC,
        tokenInSymbol: "WETH",
        tokenOutSymbol: "USDC",
        amountInRaw: amountEthWei.toString(),
        amountInFormatted: formatUnits(amountEthWei, 18),
        outDecimals: 6,
        slippage,
      });
    } catch (apiErr) {
      if (!isTradingApiUnavailableError(apiErr)) {
        throw apiErr;
      }
    }
  }

  return executeDirectBaseSepoliaV3Swap({
    poolTokenIn: UNISWAP_TOKENS.baseSepolia.WETH,
    poolTokenOut: UNISWAP_TOKENS.baseSepolia.USDC,
    sendNativeEth: !useWeth,
    tokenInSymbol: useWeth ? "WETH" : "ETH",
    tokenOutSymbol: "USDC",
    amountInRaw: amountEthWei,
    amountInFormatted: formatUnits(amountEthWei, 18),
    outDecimals: 6,
    slippagePct: slippage,
  });
}
