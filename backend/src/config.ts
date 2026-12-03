import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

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

  return {
    facilitatorUrl: process.env.X402_FACILITATOR_URL?.trim() || "https://api.testnet.blocky402.com",
    payToAccount: process.env.X402_PAY_TO_ACCOUNT?.trim() || requireEnv("HEDERA_ACCOUNT_ID"),
    priceHbar,
    priceTinybars,
  };
}

export function getEnsParentDomain(): string {
  return process.env.ENS_PARENT_DOMAIN?.trim() || "receipts-agent.eth";
}

export function getDataDir(): string {
  return path.resolve(__dirname, "../data");
}
