import { execFile } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createPublicClient, createWalletClient, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";
import {
  getEnsParentDomain,
  getEvmConfig,
  getWorkingSepoliaRpcUrl,
} from "./config.js";
import { ensureHcsTopicId, ensureSellerTreasuryAccount } from "./hcs.js";
import { getSellerConfigs } from "./sellers.js";
import type { SellerId, SellerScoreSummary, SellerStatus } from "./types.js";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENS_CLI_MJS = path.resolve(__dirname, "../node_modules/@ensdomains/cli/dist/ens.mjs");

export const ENS_RECORD_KEYS = [
  "ai.capabilities",
  "ai.endpoint",
  "ai.hcsTopic",
  "ai.price",
  "ai.claimedWinRate",
  "ai.verifiedWinRate",
  "ai.cheatCount",
  "ai.status",
  "pay.preferred",
  "ai.erc8004",
  "ai.reputationSource",
  "agent-context",
  "agent-endpoint",
  "payment-preference",
] as const;

export interface EnsAgentProfile {
  sellerId: SellerId;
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
  status: SellerStatus;
  paymentPreference: string | null;
  erc8004Ref: string | null;
  reputationSource: string | null;
  ensAppUrl: string;
}

interface EnsCliTxCalldata {
  to: `0x${string}`;
  data: `0x${string}`;
  value?: string;
}

async function runEnsCli<T>(args: string[]): Promise<T> {
  const { stdout } = await execFileAsync(process.execPath, [ENS_CLI_MJS, ...args, "--format", "json"], {
    maxBuffer: 1024 * 1024,
  });
  return JSON.parse(stdout) as T;
}

async function getSepoliaClients() {
  const rpcUrl = await getWorkingSepoliaRpcUrl();
  const evmCfg = getEvmConfig();
  const account = privateKeyToAccount(evmCfg.privateKey);
  const publicClient = createPublicClient({
    chain: sepolia,
    batch: { multicall: true },
    transport: http(rpcUrl, { retryCount: 3, timeout: 15_000 }),
  });
  const walletClient = createWalletClient({
    account,
    chain: sepolia,
    transport: http(rpcUrl, { retryCount: 3, timeout: 15_000 }),
  });
  return { rpcUrl, account, publicClient, walletClient };
}

async function broadcastCalldata(
  tx: EnsCliTxCalldata
): Promise<{ hash: `0x${string}`; explorerUrl: string }> {
  const { publicClient, walletClient } = await getSepoliaClients();
  const hash = await walletClient.sendTransaction({
    to: tx.to,
    data: tx.data,
    value: tx.value ? BigInt(tx.value) : 0n,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") {
    throw new Error(`Sepolia ENS transaction reverted: ${hash}`);
  }
  return {
    hash,
    explorerUrl: `https://sepolia.etherscan.io/tx/${hash}`,
  };
}

/**
 * Ensures the ENSv2 parent domain (`receipts-agent.eth`) has a deployed & attached
 * subregistry and that all three agent subnames exist under it.
 */
export async function ensureEnsFleetSubnames(): Promise<{
  parent: string;
  subregistryTxHashes: string[];
  createdSubnames: Array<{ ensName: string; txHash: string }>;
}> {
  const parent = getEnsParentDomain();
  const { rpcUrl, account } = await getSepoliaClients();
  const subregistryTxHashes: string[] = [];
  const createdSubnames: Array<{ ensName: string; txHash: string }> = [];

  // 1. Deploy and attach ENSv2 UserRegistry subregistry on parent if missing
  const deployInfo = await runEnsCli<{
    to?: `0x${string}`;
    data?: `0x${string}`;
    value?: string;
    subregistry?: `0x${string}`;
    alreadyDeployed?: boolean;
    alreadySet?: boolean;
  }>(["subregistry", "deploy", parent, "--deployer", account.address, "--chain", "sepolia", "--rpc", rpcUrl]);

  if (!deployInfo.alreadyDeployed && deployInfo.to && deployInfo.data) {
    const deployed = await broadcastCalldata({
      to: deployInfo.to,
      data: deployInfo.data,
      ...(deployInfo.value ? { value: deployInfo.value } : {}),
    });
    subregistryTxHashes.push(deployed.hash);
  }

  if (!deployInfo.alreadySet && deployInfo.subregistry) {
    const setSubreg = await runEnsCli<EnsCliTxCalldata>([
      "subregistry",
      "set",
      parent,
      "--registry",
      deployInfo.subregistry,
      "--chain",
      "sepolia",
      "--rpc",
      rpcUrl,
    ]);
    const attached = await broadcastCalldata(setSubreg);
    subregistryTxHashes.push(attached.hash);
  }

  // 2. Ensure each seller subname is registered under the parent subregistry
  const configs = getSellerConfigs();
  for (const sellerId of Object.keys(configs) as SellerId[]) {
    const ensName = configs[sellerId].ensName;
    const whois = await runEnsCli<{ status?: string }>([
      "whois",
      ensName,
      "--chain",
      "sepolia",
      "--rpc",
      rpcUrl,
    ]);

    if (whois.status !== "REGISTERED") {
      const subTx = await runEnsCli<EnsCliTxCalldata>([
        "subname",
        "create",
        ensName,
        "--owner",
        account.address,
        "--chain",
        "sepolia",
        "--rpc",
        rpcUrl,
      ]);
      const receipt = await broadcastCalldata(subTx);
      createdSubnames.push({ ensName, txHash: receipt.hash });
    }
  }

  return { parent, subregistryTxHashes, createdSubnames };
}

/**
 * Writes ENSIP-26 (capabilities, endpoint, score) & ENSIP-31 (payment preference)
 * records in a single multicall transaction for a seller subname.
 */
export async function syncSellerRecordsToEns(params: {
  summary: SellerScoreSummary;
  publicBackendUrl?: string;
}): Promise<{ ensName: string; txHash: string; explorerUrl: string }> {
  const { rpcUrl, account } = await getSepoliaClients();
  const baseUrl = (
    params.publicBackendUrl ||
    process.env.PUBLIC_BACKEND_URL?.trim() ||
    "http://localhost:3001"
  ).replace(/\/+$/, "");

  const sellerId = params.summary.sellerId;
  const ensName = params.summary.ensName;
  const payToAccount = await ensureSellerTreasuryAccount();
  const topicId = params.summary.hcsTopicId || (await ensureHcsTopicId());
  const priceHbar = process.env.X402_PRICE_HBAR?.trim() || "0.05";

  const signalEndpoint = `${baseUrl}/api/signal/${sellerId}`;
  const reputationSource = `hedera-hcs:${topicId}`;
  const capabilities = "market-signals,eth-usdc,hbar-sauce,commit-reveal";
  const paymentPreference = "hedera:testnet:HBAR";

  const records = [
    { type: "address", address: account.address, coinType: 60 },
    { type: "text", key: "ai.capabilities", value: capabilities },
    { type: "text", key: "ai.endpoint", value: signalEndpoint },
    { type: "text", key: "ai.hcsTopic", value: topicId },
    { type: "text", key: "ai.price", value: priceHbar },
    { type: "text", key: "ai.claimedWinRate", value: String(params.summary.claimedWinRate) },
    { type: "text", key: "ai.verifiedWinRate", value: String(params.summary.verifiedWinRate) },
    { type: "text", key: "ai.cheatCount", value: String(params.summary.cheatCount) },
    { type: "text", key: "ai.status", value: params.summary.status },
    { type: "text", key: "pay.preferred", value: paymentPreference },
    { type: "text", key: "ai.erc8004", value: `hedera:testnet:${payToAccount}` },
    { type: "text", key: "ai.reputationSource", value: reputationSource },
    { type: "text", key: "agent-context", value: `${capabilities} (${reputationSource})` },
    { type: "text", key: "agent-endpoint", value: signalEndpoint },
    { type: "text", key: "payment-preference", value: paymentPreference },
  ];

  const batchTx = await runEnsCli<EnsCliTxCalldata>([
    "set",
    "batch",
    ensName,
    "--data",
    JSON.stringify(records),
    "--chain",
    "sepolia",
    "--rpc",
    rpcUrl,
  ]);

  const sent = await broadcastCalldata(batchTx);
  return { ensName, txHash: sent.hash, explorerUrl: sent.explorerUrl };
}

export async function lookupEnsRecords(name: string) {
  const normalizedName = normalize(name);
  const publicClient = createPublicClient({ chain: sepolia, batch: { multicall: true }, transport: http(await getWorkingSepoliaRpcUrl()) });

  const [resolvedAddress, resolverAddress, values] = await Promise.all([
    publicClient.getEnsAddress({ name: normalizedName }).catch(() => null),
    publicClient.getEnsResolver({ name: normalizedName }).catch(() => null),
    Promise.all(
      ENS_RECORD_KEYS.map((key) =>
        publicClient.getEnsText({ name: normalizedName, key }).catch(() => null)
      )
    ),
  ]);

  const byKey = new Map<string, string | null>();
  ENS_RECORD_KEYS.forEach((key, idx) => byKey.set(key, values[idx] ?? null));

  return { name: normalizedName, resolvedAddress, resolverAddress, records: Object.fromEntries(byKey) };
}

/**
 * Resolves a single agent's ENSIP-26 / ENSIP-31 profile live from Ethereum Sepolia.
 * Zero hardcoded URLs, prices, or scores.
 */
export async function resolveSellerFromEns(sellerId: SellerId): Promise<EnsAgentProfile> {
  const cfg = getSellerConfigs()[sellerId];
  const { resolvedAddress, resolverAddress, records } = await lookupEnsRecords(cfg.ensName);
  const byKey = new Map(Object.entries(records));
  const parsedVerified = byKey.get("ai.verifiedWinRate");
  const parsedClaimed = byKey.get("ai.claimedWinRate");
  const parsedPrice = byKey.get("ai.price");
  const parsedCheats = byKey.get("ai.cheatCount");
  const rawStatus = byKey.get("ai.status");

  return {
    sellerId,
    ensName: cfg.ensName,
    resolvedAddress: resolvedAddress ?? null,
    resolverAddress: resolverAddress ?? null,
    capabilities: byKey.get("ai.capabilities") ?? byKey.get("agent-context") ?? null,
    endpoint: byKey.get("ai.endpoint") ?? byKey.get("agent-endpoint") ?? null,
    hcsTopic: byKey.get("ai.hcsTopic") ?? null,
    priceHbar: parsedPrice !== null ? Number(parsedPrice) : null,
    claimedWinRate: parsedClaimed !== null ? Number(parsedClaimed) : null,
    verifiedWinRate: rawStatus === "ACTIVE" || rawStatus === "PRUNED"
      ? (parsedCheats?.trim() && Number.isInteger(Number(parsedCheats)) && Number(parsedCheats) >= 0 && parsedVerified?.trim() && Number(parsedVerified) >= 0 && Number(parsedVerified) <= 100 ? Number(parsedVerified) : null) : null,
    cheatCount: parsedCheats !== null ? Number(parsedCheats) : 0,
    status: rawStatus === "PRUNED" ? "PRUNED" : "ACTIVE",
    paymentPreference: byKey.get("pay.preferred") ?? byKey.get("payment-preference") ?? null,
    erc8004Ref: byKey.get("ai.erc8004") ?? null,
    reputationSource: byKey.get("ai.reputationSource") ?? null,
    ensAppUrl: `https://sepolia.app.ens.domains/${encodeURIComponent(cfg.ensName)}`,
  };
}

export async function resolveAllSellersFromEns(): Promise<EnsAgentProfile[]> {
  const sellerIds = Object.keys(getSellerConfigs()) as SellerId[];
  return Promise.all(sellerIds.map((id) => resolveSellerFromEns(id)));
}
