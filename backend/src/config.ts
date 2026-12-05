import dns from "node:dns";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

// Prefer IPv4 DNS and disable Happy Eyeballs multi-family connect stalls on NAT64/IPv6
dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootEnvPath = path.resolve(__dirname, "../../.env");
const cwdEnvPath = path.resolve(process.cwd(), ".env");

// Load root .env first, then allow local .env override if present
dotenv.config({ path: rootEnvPath });
dotenv.config({ path: cwdEnvPath, override: false });

export function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(
      `Missing required environment variable "${name}". Copy .env.example to .env at workspace root and fill it in.`
    );
  }
  return value;
}

export function getHederaConfig() {
  return {
    accountId: requireEnv("HEDERA_ACCOUNT_ID"),
    privateKey: requireEnv("HEDERA_PRIVATE_KEY"),
    evmAddress: process.env.HEDERA_EVM_ADDRESS?.trim() || undefined,
    topicId: process.env.HEDERA_TOPIC_ID?.trim() || undefined,
    mirrorNodeBaseUrl: "https://testnet.mirrornode.hedera.com/api/v1",
  };
}

export function getX402Config() {
  const priceHbar = Number(process.env.X402_PRICE_HBAR?.trim() || "0.05");
  if (!Number.isFinite(priceHbar) || priceHbar <= 0) {
    throw new Error(`Invalid X402_PRICE_HBAR value: "${process.env.X402_PRICE_HBAR}"`);
  }
  // 1 HBAR = 100_000_000 tinybars
  const priceTinybars = String(Math.round(priceHbar * 100_000_000));

  const rawFacilitatorUrl =
    process.env.X402_FACILITATOR_URL?.trim() || "https://api.testnet.blocky402.com";
  // Map marketing site URL -> live testnet facilitator API automatically
  const facilitatorUrl =
    rawFacilitatorUrl === "https://blocky402.com" || rawFacilitatorUrl === "https://blocky402.com/"
      ? "https://api.testnet.blocky402.com"
      : rawFacilitatorUrl;

  return {
    facilitatorUrl,
    payToAccount: process.env.X402_PAY_TO_ACCOUNT?.trim() || requireEnv("HEDERA_ACCOUNT_ID"),
    priceHbar,
    priceTinybars,
  };
}

export function getUniswapConfig() {
  return {
    apiKey: requireEnv("UNISWAP_API_KEY"),
    apiBaseUrl: "https://trade-api.gateway.uniswap.org/v1",
    baseSepoliaRpcUrl:
      process.env.BASE_SEPOLIA_RPC_URL?.trim() || "https://base-sepolia-rpc.publicnode.com",
  };
}

export function getEvmConfig() {
  const rawKey = requireEnv("EVM_PRIVATE_KEY");
  const normalizedKey = (rawKey.startsWith("0x") ? rawKey : `0x${rawKey}`) as `0x${string}`;
  return {
    privateKey: normalizedKey,
    ethSepoliaRpcUrl:
      process.env.ETH_SEPOLIA_RPC_URL?.trim() || "https://ethereum-sepolia-rpc.publicnode.com",
    ethSepoliaFallbackRpcUrl: "https://ethereum-sepolia-rpc.publicnode.com",
    baseSepoliaRpcUrl:
      process.env.BASE_SEPOLIA_RPC_URL?.trim() || "https://base-sepolia-rpc.publicnode.com",
    baseSepoliaFallbackRpcUrl: "https://base-sepolia-rpc.publicnode.com",
  };
}

let cachedSepoliaRpc: string | undefined;
let cachedBaseSepoliaRpc: string | undefined;

async function pickHealthyRpc(primary: string, fallback: string): Promise<string> {
  if (!primary || primary === fallback) return fallback;
  try {
    const res = await fetch(primary, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) return primary;
  } catch {
    // Fall back to public RPC when primary fails or lacks network enablement
  }
  return fallback;
}

export async function getWorkingSepoliaRpcUrl(): Promise<string> {
  if (cachedSepoliaRpc) return cachedSepoliaRpc;
  const cfg = getEvmConfig();
  cachedSepoliaRpc = await pickHealthyRpc(cfg.ethSepoliaRpcUrl, cfg.ethSepoliaFallbackRpcUrl);
  return cachedSepoliaRpc;
}

export async function getWorkingBaseSepoliaRpcUrl(): Promise<string> {
  if (cachedBaseSepoliaRpc) return cachedBaseSepoliaRpc;
  const cfg = getEvmConfig();
  cachedBaseSepoliaRpc = await pickHealthyRpc(
    cfg.baseSepoliaRpcUrl,
    cfg.baseSepoliaFallbackRpcUrl
  );
  return cachedBaseSepoliaRpc;
}

export function getGroqConfig() {
  const configured = process.env.GROQ_MODEL?.trim();
  const candidates = Array.from(
    new Set([
      ...(configured ? [configured] : []),
      "openai/gpt-oss-120b",
      "qwen/qwen3.8-27b",
      "openai/gpt-oss-20b",
    ])
  );
  return {
    apiKey: requireEnv("GROQ_API_KEY"),
    model: configured || "openai/gpt-oss-120b",
    modelCandidates: candidates,
  };
}

export function getEnsParentDomain(): string {
  return process.env.ENS_PARENT_DOMAIN?.trim() || "receipts-agent.eth";
}

export function getDataDir(): string {
  return path.resolve(__dirname, "../data");
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  attempts = 4
): Promise<Response> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, init);
      if (res.status >= 500 && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 800 * (i + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 800 * (i + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
}
