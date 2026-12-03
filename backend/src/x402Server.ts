import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type Express, type Request, type Response } from "express";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import type { RouteConfig, RoutesConfig } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { paymentMiddleware } from "@x402/express";
import { HBAR_ASSET_ID, HEDERA_TESTNET_CAIP2 } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { getX402Config } from "./config.js";
import { buildHashScanTopicUrl, ensureHcsTopicId } from "./hcs.js";
import {
  commitSellerPrediction,
  getSellerConfigs,
  readStoredSecrets,
  type StoredSignalSecret,
} from "./sellers.js";
import type { MarketPair, SellerId } from "./types.js";

/**
 * Fetches live spot price observations (no dummy constants) so an on-demand
 * signal commit uses real current market ticks.
 */
async function fetchLiveSpotTicks(pair: MarketPair): Promise<number[]> {
  const symbol = pair === "ETH/USDC" ? "ETH-USD" : "HBAR-USD";
  const url = `https://api.coinbase.com/v2/prices/${symbol}/spot`;

  const res1 = await fetch(url, { headers: { accept: "application/json" } });
  if (!res1.ok) {
    throw new Error(`Failed to fetch ${symbol} spot price: HTTP ${res1.status}`);
  }
  const b1 = (await res1.json()) as { data?: { amount?: string } };
  const p1 = Number(b1.data?.amount);
  if (!Number.isFinite(p1) || p1 <= 0) {
    throw new Error(`Invalid spot price from Coinbase for ${symbol}`);
  }

  await new Promise((resolve) => setTimeout(resolve, 600));
  const res2 = await fetch(url, { headers: { accept: "application/json" } });
  const b2 = (await res2.json()) as { data?: { amount?: string } };
  const p2 = Number(b2.data?.amount) || p1;
  return [p1, p2];
}

async function getOrCommitActiveSignal(
  sellerId: SellerId,
  pair: MarketPair
): Promise<StoredSignalSecret> {
  const now = Date.now();
  const existing = readStoredSecrets()
    .filter(
      (s) =>
        s.sellerId === sellerId &&
        s.pair === pair &&
        !s.revealTx &&
        s.windowEndMs > now
    )
    .sort((a, b) => b.windowStartMs - a.windowStartMs)[0];

  if (existing) {
    return existing;
  }

  const topicId = await ensureHcsTopicId();
  const liveTicks = await fetchLiveSpotTicks(pair);
  const windowStartMs = now + 20_000;
  const windowEndMs = windowStartMs + 5 * 60_000;
  const windowId = `${pair.replace("/", "-")}-${now}`;

  return commitSellerPrediction({
    topicId,
    sellerId,
    windowId,
    pair,
    recentPrices: liveTicks,
    windowStartMs,
    windowEndMs,
  });
}

export function createX402App(): Express {
  const x402Cfg = getX402Config();
  const sellerConfigs = getSellerConfigs();

  const app = express();
  app.use(cors({ exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"] }));
  app.use(express.json());

  const facilitatorClient = new HTTPFacilitatorClient({
    url: x402Cfg.facilitatorUrl,
  });

  const resourceServer = new x402ResourceServer(facilitatorClient).register(
    HEDERA_TESTNET_CAIP2,
    new ExactHederaScheme()
  );

  const buildRouteConfig = (sellerId: SellerId): RouteConfig => ({
    accepts: {
      scheme: "exact",
      payTo: x402Cfg.payToAccount,
      price: {
        asset: HBAR_ASSET_ID,
        amount: x402Cfg.priceTinybars,
      },
      network: HEDERA_TESTNET_CAIP2 as Network,
      maxTimeoutSeconds: 120,
    },
    description: `Unlock live HCS-committed trading signal from ${sellerConfigs[sellerId].ensName}`,
    mimeType: "application/json",
  });

  const routes: RoutesConfig = {
    "GET /api/signal/momentum": buildRouteConfig("momentum"),
    "GET /api/signal/random": buildRouteConfig("random"),
    "GET /api/signal/fakealpha": buildRouteConfig("fakealpha"),
  };

  app.use(paymentMiddleware(routes, resourceServer));

  // Public health check (free)
  app.get("/api/health", (_req: Request, res: Response) => {
    res.json({
      ok: true,
      service: "receipts-x402-gateway",
      network: HEDERA_TESTNET_CAIP2,
      facilitator: x402Cfg.facilitatorUrl,
      payTo: x402Cfg.payToAccount,
      priceHbar: x402Cfg.priceHbar,
    });
  });

  // Public commitment catalog (free — reveals ONLY hashes, NEVER predictions/salts)
  app.get("/api/sellers/public", async (_req: Request, res: Response) => {
    try {
      const topicId = await ensureHcsTopicId();
      const secrets = readStoredSecrets();
      const summary = (Object.keys(sellerConfigs) as SellerId[]).map((id) => {
        const cfg = sellerConfigs[id];
        const commits = secrets.filter((s) => s.sellerId === id);
        const latest = commits[commits.length - 1];
        return {
          sellerId: id,
          ensName: cfg.ensName,
          displayName: cfg.displayName,
          claimedWinRate: cfg.claimedWinRate,
          priceHbar: x402Cfg.priceHbar,
          hcsTopicId: topicId,
          hashScanTopicUrl: buildHashScanTopicUrl(topicId),
          totalCommits: commits.length,
          latestCommitmentHash: latest?.commitmentHash ?? null,
          latestWindowId: latest?.windowId ?? null,
        };
      });
      res.json({ ok: true, sellers: summary });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load sellers",
      });
    }
  });

  // x402-protected signal endpoints (requires real Blocky402 settlement on hedera:testnet)
  app.get("/api/signal/:seller", async (req: Request, res: Response) => {
    const sellerParam = String(req.params.seller ?? "").toLowerCase() as SellerId;
    if (sellerParam !== "momentum" && sellerParam !== "random" && sellerParam !== "fakealpha") {
      res.status(404).json({ ok: false, error: `Unknown seller "${sellerParam}"` });
      return;
    }

    const pairParam = String(req.query.pair ?? "ETH/USDC").toUpperCase();
    const pair: MarketPair = pairParam === "HBAR/SAUCE" ? "HBAR/SAUCE" : "ETH/USDC";

    try {
      const signal = await getOrCommitActiveSignal(sellerParam, pair);
      res.json({
        ok: true,
        paidVia: "x402:hedera:testnet",
        facilitator: x402Cfg.facilitatorUrl,
        priceHbar: x402Cfg.priceHbar,
        signal: {
          sellerId: signal.sellerId,
          ensName: signal.ensName,
          windowId: signal.windowId,
          pair: signal.pair,
          direction: signal.direction,
          targetMovePct: signal.targetMovePct,
          rationale: signal.rationale,
          commitmentHash: signal.commitmentHash,
          salt: signal.salt,
          windowStartIso: new Date(signal.windowStartMs).toISOString(),
          windowEndIso: new Date(signal.windowEndMs).toISOString(),
          commitTx: signal.commitTx,
        },
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to generate/retrieve signal",
      });
    }
  });

  return app;
}

export async function startX402Server(port = Number(process.env.PORT || 3001)): Promise<{
  server: Server;
  port: number;
  baseUrl: string;
}> {
  const app = createX402App();
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      const address = server.address();
      const actualPort = typeof address === "object" && address ? address.port : port;
      resolve({
        server,
        port: actualPort,
        baseUrl: `http://127.0.0.1:${actualPort}`,
      });
    });
  });
}

const isDirectEntry =
  process.argv[1] && pathCompare(fileURLToPath(import.meta.url), process.argv[1]);

function pathCompare(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

if (isDirectEntry) {
  startX402Server()
    .then(({ port, baseUrl }) => {
      console.log(`🚀 Receipts x402 Server listening at ${baseUrl} (port ${port})`);
      console.log(`   Protected endpoints: GET /api/signal/momentum | /random | /fakealpha`);
    })
    .catch((err) => {
      console.error("Failed to start x402 server:", err);
      process.exit(1);
    });
}
