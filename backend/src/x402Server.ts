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
  executeAgentChatCommand,
  type AgentChatContext,
} from "./agentOrchestrator.js";
import {
  runBuyerAgent,
  type BuyerAgentRunInput,
  type VenuePreference,
} from "./buyerAgent.js";
import { getEnsParentDomain, getX402Config } from "./config.js";
import { initDatabase, isDatabaseConnected, isDatabaseEnabled } from "./db.js";
import { lookupEnsRecords, resolveAllSellersFromEns, syncSellerRecordsToEns } from "./ens.js";
import {
  readWindowSnapshots,
  captureEndPriceSnapshot,
  captureStartPriceSnapshot,
  gradeAllFromMirrorNode,
  scheduleLiveForecastWindow,
} from "./grader.js";
import {
  buildHashScanTopicUrl,
  ensureHcsTopicId,
  ensureSellerTreasuryAccount,
  fetchMirrorTopicMessages,
} from "./hcs.js";
import {
  commitSellerPrediction,
  fetchLiveMarketFeed,
  getSellerConfigs,
  readStoredSecrets,
  revealSellerPrediction,
  simulateFakeAlphaBackdatedCommit,
  type StoredSignalSecret,
} from "./sellers.js";
import { getHederaBalances } from "./saucerswap.js";
import { getBaseSepoliaBalances } from "./uniswap.js";
import { getAllAgentTasks, upsertStoredTask } from "./taskStore.js";
import type {
  AgentTaskOperation,
  HcsAgentDecisionPayload,
  MarketPair,
  SellerId,
  WalletBalancesSnapshot,
} from "./types.js";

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
  const feed = await fetchLiveMarketFeed(pair, { quick: true });
  const commitNow = Date.now();
  const windowStartMs = commitNow + 60_000;
  const windowEndMs = windowStartMs + 5 * 60_000;
  const windowId = `X402-SIG-${pair.replace("/", "-")}-${commitNow}`;

  return commitSellerPrediction({
    topicId,
    sellerId,
    windowId,
    pair,
    recentPrices: feed.recentPrices,
    marketContext: feed.marketContext,
    windowStartMs,
    windowEndMs,
  });
}

export async function createX402App(): Promise<Express> {
  await initDatabase();
  const x402Cfg = getX402Config();
  const payToAccount = await ensureSellerTreasuryAccount();
  const sellerConfigs = getSellerConfigs();

  const app = express();
  app.use(cors({ exposedHeaders: ["PAYMENT-REQUIRED", "PAYMENT-RESPONSE", "X-PAYMENT-RESPONSE"] }));
  app.use(express.json());

  // Keep local signing routes off-limits to unrelated websites in the browser.
  app.use("/api", (req, res, next) => {
    const origin = req.get("origin");
    if (req.method === "POST" && origin && origin !== process.env.RECEIPTS_WEB_ORIGIN &&
        !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(origin)) {
      res.status(403).json({ error: "This website cannot submit commands to the gateway." });
      return;
    }
    next();
  });

  const facilitatorClient = new HTTPFacilitatorClient({
    url: x402Cfg.facilitatorUrl,
    timeoutMs: 30_000,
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

  // Public health check (free)
  app.get(["/health", "/api/health"], async (_req: Request, res: Response) => {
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
      database: {
        enabled: isDatabaseEnabled(),
        connected: isDatabaseConnected(),
      },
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

  app.get("/api/ens", async (req, res) => {
    const name = req.query.name;
    if (typeof name !== "string" || name.length > 255 || !name.endsWith(".eth")) {
      res.status(400).json({ error: "Enter a .eth name." });
      return;
    }
    try {
      const profile = await lookupEnsRecords(name);
      if (!profile.resolverAddress) {
        res.status(404).json({ error: "No Sepolia resolver returned for this name." });
        return;
      }
      res.json(profile);
    } catch {
      res.status(503).json({ error: "Could not resolve this name on Sepolia." });
    }
  });

  app.get("/api/benchmarks", (_req, res) => {
    res.json({ source: "Gateway-captured quotes", snapshots: readWindowSnapshots() });
  });

  // Full live marketplace state: Sepolia ENS profiles + Hedera Mirror Node graded history + AI audit logs
  app.get("/api/marketplace", async (_req: Request, res: Response) => {
    try {
      const topicId = await ensureHcsTopicId();
      const [ensProfiles, mirrorMessages, baseBal, hederaBal] = await Promise.all([
        resolveAllSellersFromEns(),
        fetchMirrorTopicMessages(topicId, { limit: 100, order: "asc", maxPages: Infinity }),
        getBaseSepoliaBalances().catch(() => null),
        getHederaBalances().catch(() => null),
      ]);
      const wallets: WalletBalancesSnapshot = {
        capturedAtIso: new Date().toISOString(),
        ...(baseBal
          ? {
              baseSepolia: {
                address: baseBal.address,
                ethFormatted: baseBal.ethFormatted,
                usdcFormatted: baseBal.usdcFormatted,
                wethFormatted: baseBal.wethFormatted,
              },
            }
          : {}),
        ...(hederaBal
          ? {
              hederaTestnet: {
                accountId: hederaBal.accountId,
                hbarFormatted: hederaBal.hbarFormatted,
                sauceFormatted: hederaBal.sauceFormatted,
              },
            }
          : {}),
      };
      const gradedSummaries = await gradeAllFromMirrorNode(topicId, {
        messages: mirrorMessages,
      });

      const decisionLogs = [...mirrorMessages]
        .reverse()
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
        wallets,
        sellers,
        decisionLogs,
      });
    } catch (err) {
      console.error("[/api/marketplace] Error:", err);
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
      const summaries = await gradeAllFromMirrorNode(topicId);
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
      const feed = await fetchLiveMarketFeed("ETH/USDC");
      const now = Date.now();
      const windowId = `LIVE-RND-${now}`;
      const { windowStartMs, windowEndMs } = scheduleLiveForecastWindow(now);

      await commitSellerPrediction({
        topicId,
        sellerId: "momentum",
        windowId,
        pair: "ETH/USDC",
        recentPrices: feed.recentPrices,
        marketContext: feed.marketContext,
        windowStartMs,
        windowEndMs,
      });
      await commitSellerPrediction({
        topicId,
        sellerId: "random",
        windowId,
        pair: "ETH/USDC",
        recentPrices: feed.recentPrices,
        marketContext: feed.marketContext,
        windowStartMs,
        windowEndMs,
      });

      await new Promise(resolve => setTimeout(resolve, Math.max(0, windowStartMs - Date.now())));
      await captureStartPriceSnapshot({
        windowId,
        pair: "ETH/USDC",
        windowStartMs,
        windowEndMs,
      });

      await new Promise(resolve => setTimeout(resolve, Math.max(0, windowEndMs - Date.now())));
      const endSnap = await captureEndPriceSnapshot(windowId);

      await revealSellerPrediction({ topicId, sellerId: "momentum", windowId });
      await revealSellerPrediction({ topicId, sellerId: "random", windowId });

      await new Promise((resolve) => setTimeout(resolve, 2_500));
      const summaries = await gradeAllFromMirrorNode(topicId);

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
      upsertStoredTask({
        taskId: `TASK-${Date.now()}-buy`,
        operation: "BUYER_TRADE",
        prompt: `Run Buyer Agent (${pair}, amount ${tradeAmount}, venue ${input.venuePreference})`,
        createdAtIso: result.steps[0]?.timestampIso ?? new Date().toISOString(),
        updatedAtIso: new Date().toISOString(),
        status: result.status,
        summary: result.guardrailReason,
        groqReasoning: result.groqReasoning,
        pair,
        tradeAmount,
        venuePreference: input.venuePreference ?? "AUTO",
        selectedSeller: result.selectedSeller?.ensName ?? null,
        rejectedSellers: result.rejectedSellers,
        x402TxUrl: result.paidSignal?.settlement?.hashScanTxUrl ?? null,
        saucerSwapTxUrl: result.saucerSwap?.hashScanTxUrl ?? null,
        uniswapTxUrl: result.uniswapSwap?.baseScanTxUrl ?? null,
        decisionAuditTxUrl: result.decisionAuditTx?.hashScanTxUrl ?? null,
        ensExplorerUrl: result.selectedSeller?.ensAppUrl ?? null,
        guardrailReason: result.guardrailReason,
        steps: result.steps,
      });
      res.json({ ok: true, result });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Buyer agent execution failed",
      });
    }
  });

  // Full task execution history (local persistent tasks merged with Mirror Node AGENT_DECISION records)
  app.get("/api/tasks", async (_req: Request, res: Response) => {
    try {
      const tasks = await getAllAgentTasks();
      res.json({ ok: true, tasks });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Failed to load agent tasks",
      });
    }
  });

  const resolveSelfBaseUrl = (req: Request): string =>
    process.env.PUBLIC_BACKEND_URL?.trim() &&
    !process.env.PUBLIC_BACKEND_URL.includes("localhost")
      ? process.env.PUBLIC_BACKEND_URL.trim()
      : `${req.protocol}://${req.get("host")}`;

  // Conversational agent command endpoint (JSON)
  app.post("/api/agent/chat", async (req: Request, res: Response) => {
    try {
      const body = (req.body ?? {}) as Partial<{
        message: string;
        actionHint: AgentTaskOperation;
        context: AgentChatContext;
      }>;
      const message = String(body.message ?? "").trim() || "Audit ENSv2 marketplace";
      const outcome = await executeAgentChatCommand({
        message,
        ...(body.actionHint ? { actionHint: body.actionHint } : {}),
        ...(body.context ? { context: body.context } : {}),
        selfBaseUrl: resolveSelfBaseUrl(req),
      });
      res.json({ ok: true, ...outcome });
    } catch (err) {
      res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Agent chat execution failed",
      });
    }
  });

  // Live Server-Sent Events (SSE) endpoint streaming real onchain execution steps to chat UI
  app.post("/api/agent/chat/stream", async (req: Request, res: Response) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const writeEvent = (event: string, data: unknown) => {
      if (!res.writableEnded) {
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      }
    };

    try {
      const body = (req.body ?? {}) as Partial<{
        message: string;
        actionHint: AgentTaskOperation;
        context: AgentChatContext;
      }>;
      const message = String(body.message ?? "").trim() || "Audit ENSv2 marketplace";
      const outcome = await executeAgentChatCommand(
        {
          message,
          ...(body.actionHint ? { actionHint: body.actionHint } : {}),
          ...(body.context ? { context: body.context } : {}),
          selfBaseUrl: resolveSelfBaseUrl(req),
        },
        (step) => writeEvent("step", step)
      );
      writeEvent("result", { ok: true, ...outcome });
    } catch (err) {
      writeEvent("error", {
        ok: false,
        error: err instanceof Error ? err.message : "Agent chat stream failed",
      });
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // x402-protected signal endpoints (mounted after public routes so Blocky402 warm-up never blocks /api/marketplace)
  let protectSignal: ReturnType<typeof paymentMiddleware> | undefined;
  app.use((req, res, next) => {
    if (req.method !== "GET" || !req.path.startsWith("/api/signal/")) {
      return next();
    }
    protectSignal ??= paymentMiddleware(routes, resourceServer);
    return protectSignal(req, res, next);
  });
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
  return new Promise((resolve, reject) => {
    const host = process.env.RECEIPTS_BIND_HOST?.trim() ||
      (process.env.RENDER === "true" ? "0.0.0.0" : "127.0.0.1");
    const server = app.listen(port, host, (error?: Error) => {
      if (error) {
        if ((error as NodeJS.ErrnoException).code === "EADDRINUSE") {
          console.error(`[gateway] ${host}:${port} is already in use. Check the existing listener or set PORT to a free port.`);
        }
        reject(error);
        return;
      }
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
  process.on("uncaughtExceptionMonitor", (error, origin) => {
    console.error(`[gateway] Fatal ${origin}:`, error);
  });
  startX402Server()
    .then(({ server, port }) => {
      server.once("close", () => console.warn(`[gateway] HTTP listener closed on port ${port}.`));
      const address = server.address();
      const host = address && typeof address === "object" ? address.address : address;
      console.log(`🚀 Receipts Backend + x402 Server listening on ${host} (port ${port})`);
      console.log(`   Protected x402 routes: GET /api/signal/momentum | /random | /fakealpha`);
      console.log(`   Dashboard APIs: GET /api/marketplace | POST /api/buyer/run | POST /api/cheater/simulate`);
    })
    .catch((err) => {
      console.error("Failed to start server:", err);
      process.exit(1);
    });
}
