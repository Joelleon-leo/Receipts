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
import {
  runBuyerAgent,
  type BuyerAgentRunInput,
  type VenuePreference,
} from "./buyerAgent.js";
import { getEnsParentDomain, getX402Config } from "./config.js";
import { resolveAllSellersFromEns, syncSellerRecordsToEns } from "./ens.js";
import {
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
} from "./grader.js";
import {
  buildHashScanTopicUrl,
  ensureHcsTopicId,
  ensureSellerTreasuryAccount,
  fetchMirrorTopicMessages,
} from "./hcs.js";
import {
  commitSellerPrediction,
  getSellerConfigs,
  readStoredSecrets,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
  type StoredSignalSecret,
} from "./sellers.js";
import type { HcsAgentDecisionPayload, MarketPair, SellerId } from "./types.js";
import { fetchUniswapEthUsdcPrice } from "./uniswap.js";

/**
 * Fetches live spot price observations (no dummy constants) so an on-demand
 * signal commit uses real current market ticks.
 */
async function fetchLiveSpotTicks(pair: MarketPair): Promise<number[]> {
  if (pair === "ETH/USDC") {
    const q1 = await fetchUniswapEthUsdcPrice();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const q2 = await fetchUniswapEthUsdcPrice();
    return [q1.ethPriceUsd, q2.ethPriceUsd];
  }

  const url = "https://api.coinbase.com/v2/prices/HBAR-USD/spot";
  const res1 = await fetch(url, { headers: { accept: "application/json" } });
  if (!res1.ok) {
    throw new Error(`Failed to fetch HBAR-USD spot price: HTTP ${res1.status}`);
  }
  const b1 = (await res1.json()) as { data?: { amount?: string } };
  const p1 = Number(b1.data?.amount);
  if (!Number.isFinite(p1) || p1 <= 0) {
    throw new Error("Invalid spot price from Coinbase for HBAR-USD");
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

export async function createX402App(): Promise<Express> {
  const x402Cfg = getX402Config();
  const payToAccount = await ensureSellerTreasuryAccount();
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
      payTo: payToAccount,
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
  app.get("/api/health", async (_req: Request, res: Response) => {
    const topicId = await ensureHcsTopicId();
    res.json({
      ok: true,
      service: "receipts-x402-gateway",
      network: HEDERA_TESTNET_CAIP2,
      facilitator: x402Cfg.facilitatorUrl,
      payTo: payToAccount,
      priceHbar: x402Cfg.priceHbar,
      hcsTopicId: topicId,
      ensParentDomain: getEnsParentDomain(),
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

  // Full live marketplace state: Sepolia ENS profiles + Hedera Mirror Node graded history + AI audit logs
  app.get("/api/marketplace", async (_req: Request, res: Response) => {
    try {
      const topicId = await ensureHcsTopicId();
      const [ensProfiles, gradedSummaries, mirrorMessages] = await Promise.all([
        resolveAllSellersFromEns(),
        gradeAllFromMirrorNode(topicId),
        fetchMirrorTopicMessages(topicId, { limit: 100, order: "desc" }),
      ]);

      const decisionLogs = mirrorMessages
        .filter((m) => m.parsed?.type === "AGENT_DECISION")
        .map((m) => ({
          sequenceNumber: m.sequenceNumber,
          consensusIso: m.consensusIso,
          hashScanTopicUrl: buildHashScanTopicUrl(topicId),
          ...(m.parsed as HcsAgentDecisionPayload),
        }));

      const sellers = gradedSummaries.map((summary) => {
        const ens = ensProfiles.find((e) => e.sellerId === summary.sellerId) ?? null;
        return {
          ...summary,
          ens,
        };
      });

      res.json({
        ok: true,
        parentEns: getEnsParentDomain(),
        parentEnsUrl: `https://sepolia.app.ens.domains/${encodeURIComponent(getEnsParentDomain())}`,
        hcsTopicId: topicId,
        hashScanTopicUrl: buildHashScanTopicUrl(topicId),
        payToAccount,
        sellers,
        decisionLogs,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load marketplace",
      });
    }
  });

  // Live "Catch a Cheater" demo action: posts backdated fakealpha commit to HCS + prunes on Sepolia ENS
  app.post("/api/cheater/simulate", async (_req: Request, res: Response) => {
    try {
      const topicId = await ensureHcsTopicId();
      const now = Date.now();
      const cheatWindowId = `CHEAT-DEMO-${now}`;

      const cheat = await simulateFakeAlphaBackdatedCommit({
        topicId,
        windowId: cheatWindowId,
        pair: "ETH/USDC",
        winningDirection: "UP",
        pastWindowStartMs: now - 30_000,
        windowEndMs: now + 5_000,
      });

      await new Promise((resolve) => setTimeout(resolve, 2500));
      const summaries = await gradeAllFromMirrorNode(topicId, { nowMs: now + 10_000 });
      const fakeSummary = summaries.find((s) => s.sellerId === "fakealpha");
      let ensSyncTx: { ensName: string; txHash: string; explorerUrl: string } | null = null;
      if (fakeSummary) {
        ensSyncTx = await syncSellerRecordsToEns({ summary: fakeSummary });
      }

      res.json({
        ok: true,
        cheatWindowId,
        commitTx: cheat.commitTx,
        revealTx: cheat.revealTx,
        updatedFakeAlpha: fakeSummary ?? null,
        ensSyncTx,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Cheater simulation failed",
      });
    }
  });

  // Runs a genuine live commit -> Uniswap quote -> reveal -> grade -> ENS sync round
  app.post("/api/round/run", async (_req: Request, res: Response) => {
    try {
      const topicId = await ensureHcsTopicId();
      const liveTicks = await fetchLiveSpotTicks("ETH/USDC");
      const now = Date.now();
      const windowId = `LIVE-RND-${now}`;
      const windowStartMs = now + 22_000;
      const windowEndMs = windowStartMs + 10_000;

      await captureStartPriceSnapshot({
        windowId,
        pair: "ETH/USDC",
        windowStartMs,
        windowEndMs,
      });

      await commitSellerPrediction({
        topicId,
        sellerId: "momentum",
        windowId,
        pair: "ETH/USDC",
        recentPrices: liveTicks,
        windowStartMs,
        windowEndMs,
      });
      await commitSellerPrediction({
        topicId,
        sellerId: "random",
        windowId,
        pair: "ETH/USDC",
        recentPrices: liveTicks,
        windowStartMs,
        windowEndMs,
      });

      await new Promise((resolve) => setTimeout(resolve, 6_000));
      const endSnap = await captureEndPriceSnapshot(windowId);

      await revealSellerPrediction({ topicId, sellerId: "momentum", windowId });
      await revealSellerPrediction({ topicId, sellerId: "random", windowId });

      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const summaries = await gradeAllFromMirrorNode(topicId, { nowMs: windowEndMs + 10_000 });

      const ensUpdates = [];
      for (const s of summaries.filter((x) => x.sellerId !== "fakealpha")) {
        ensUpdates.push(await syncSellerRecordsToEns({ summary: s }));
      }

      res.json({
        ok: true,
        windowId,
        startPriceUsd: endSnap.startPriceUsd,
        endPriceUsd: endSnap.endPriceUsd,
        summaries,
        ensUpdates,
      });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Live round failed",
      });
    }
  });

  // Autonomous Groq Buyer Agent + Guardrails + x402 + SaucerSwap / Uniswap execution
  app.post("/api/buyer/run", async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Partial<{
        pair: MarketPair;
        tradeAmount: number;
        venuePreference: VenuePreference;
        minVerifiedWinRate: number;
        humanApprovalThreshold: number;
        maxTradeCap: number;
        humanApproved: boolean;
      }>;

      const pair: MarketPair = body.pair === "ETH/USDC" ? "ETH/USDC" : "HBAR/SAUCE";
      const tradeAmount = Number(body.tradeAmount ?? 1);
      const localSelfBase = `${req.protocol}://${req.get("host")}`;

      const input: BuyerAgentRunInput = {
        pair,
        tradeAmount,
        venuePreference: body.venuePreference ?? "AUTO",
        humanApproved: Boolean(body.humanApproved),
        endpointBaseOverride:
          process.env.PUBLIC_BACKEND_URL?.trim() &&
          !process.env.PUBLIC_BACKEND_URL.includes("localhost")
            ? process.env.PUBLIC_BACKEND_URL.trim()
            : localSelfBase,
        policy: {
          ...(body.minVerifiedWinRate !== undefined
            ? { minVerifiedWinRate: Number(body.minVerifiedWinRate) }
            : {}),
          ...(body.humanApprovalThreshold !== undefined
            ? {
                humanApprovalThresholdHbar: Number(body.humanApprovalThreshold),
                humanApprovalThresholdUsdc: Number(body.humanApprovalThreshold),
              }
            : {}),
          ...(body.maxTradeCap !== undefined
            ? {
                maxTradeHbar: Number(body.maxTradeCap),
                maxTradeUsdc: Number(body.maxTradeCap),
              }
            : {}),
        },
      };

      const result = await runBuyerAgent(input);
      res.json({ ok: true, result });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Buyer agent execution failed",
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
  const app = await createX402App();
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
      console.log(`🚀 Receipts Backend + x402 Server listening at ${baseUrl} (port ${port})`);
      console.log(`   Protected x402 routes: GET /api/signal/momentum | /random | /fakealpha`);
      console.log(`   Dashboard APIs: GET /api/marketplace | POST /api/buyer/run | POST /api/cheater/simulate`);
    })
    .catch((err) => {
      console.error("Failed to start server:", err);
      process.exit(1);
    });
}
