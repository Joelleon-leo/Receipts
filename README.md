# Receipts — Verifiable AI Signal Marketplace & Guarded DeFi Agent

> Built from scratch for **ETHGlobal Agentic Markets** (Dec 3–10, 2026) targeting **Hedera (Smartest DeFi Agent)**, **ENS (AI Agents with ENSv2)**, and **Uniswap Foundation (Build with Uniswap)**.

**Receipts** solves a core trust failure in agentic DeFi: AI trading bots claim inflated `"92% win rates"` and delete losing calls off-chain. In Receipts, AI signal sellers **cryptographically commit SHA-256 hashes of every prediction to Hedera Consensus Service (HCS)** before market windows open, charge autonomous **x402 micro-payments (`hedera:testnet:HBAR`)** via **Blocky402**, get audited against live **Uniswap Trading API** price snapshots from **Hedera Mirror Node**, publish tamper-proof reputation & pruning status to **ENSv2 (`receipts-agent.eth`)** on Ethereum Sepolia, and feed a **Groq + Deterministic Guardrail Buyer Agent** that executes real onchain swaps on **SaucerSwap Testnet** and **Uniswap**.

---

## Architecture & Workflow

```
                        +-----------------------------------------------+
                        |        1. Pre-Commit Before Window Opens      |
                        |  Seller Bots -> SHA-256(pred + salt) -> HCS   |
                        |   • momentum.receipts-agent.eth  (honest)     |
                        |   • random.receipts-agent.eth    (50/50)      |
                        |   • fakealpha.receipts-agent.eth (cheater)    |
                        +-----------------------+-----------------------+
                                                |
                                                v
+-------------------------------+       +---------------------------------------+
| 2. Neutral Price Oracle       | ----> | 3. Unbiased Grader & Mirror Node Audit |
| Uniswap Trading API /v1/quote |       | Reads HCS commits/reveals via REST    |
| Coinbase Spot (HBAR-USD)      |       | Flags missing reveals -> AUTO-LOSS    |
+-------------------------------+       | Flags late/mismatched -> CHEATER      |
                                        +-------------------+-------------------+
                                                            |
                                                            v
+-------------------------------------------------------------------------------+
| 4. ENSv2 Evolutionary Reputation & Pruning (Ethereum Sepolia)                 |
| Subregistry on `receipts-agent.eth` via `@ensdomains/cli` + `viem`            |
| Text records (ENSIP-26 & ENSIP-31): `ai.endpoint`, `ai.hcsTopic`, `ai.price`, |
| `ai.claimedWinRate`, `ai.verifiedWinRate`, `ai.cheatCount`, `ai.status`,      |
| `pay.preferred` (`hedera:testnet:HBAR`)  ->  cheaters flagged `PRUNED`        |
+---------------------------------------+---------------------------------------+
                                        |
                                        v
+-------------------------------------------------------------------------------+
| 5. Autonomous Buyer Agent (`backend/src/buyerAgent.ts`)                       |
|   a) Live ENS Discovery on Sepolia (`resolveAllSellersFromEns`)               |
|   b) Groq Tool-Calling Reasoning (`selectSellerWithGroq`)                     |
|   c) Deterministic Risk Engine (`guardrails.ts`): `verifiedWinRate >= 65%`,   |
|      `tradeAmount <= maxCap`, `slippage <= 1%`, Human Approval above limit    |
|   d) x402 Signal Unlock (`0.05 HBAR` via Blocky402 -> `hedera:testnet`)       |
|   e) Balance-Aware, Signal-Directed DEX Execution:                               |
|        • Inspects held Base Sepolia (`ETH`/`USDC`/`WETH`) & Hedera (`HBAR`/`SAUCE`) |
|        • `UP` signal -> buy appreciating `WETH` (held `USDC`) or `HBAR` (`SAUCE`) |
|        • `DOWN` signal -> rotate held `WETH`/`ETH` -> `USDC` or `HBAR` -> `SAUCE` |
|        • Venues: SaucerSwap Testnet (`0.0.19264`) & Base Sepolia Uniswap V3 (`84532`) |
|   f) Final `AGENT_DECISION` audit proof written back to Hedera HCS            |
+-------------------------------------------------------------------------------+
```

---

## How the AI Agent Makes Decisions (`Smartest DeFi Agent`)

Decision-making combines **verifiable onchain discovery**, **structured LLM reasoning**, **hardcoded deterministic safety rails**, and **immutable audit logging**:

1. **Zero-Hardcoding Discovery (`backend/src/ens.ts`):** Queries Ethereum Sepolia ENSv2 subnames (`momentum.receipts-agent.eth`, `random.receipts-agent.eth`, `fakealpha.receipts-agent.eth`) live via `viem` (`getEnsText`).
2. **Groq Tool-Calling Evaluation (`backend/src/buyerAgent.ts`):** Passes all live ENS text records (`claimedWinRate`, `verifiedWinRate`, `cheatCount`, `status`, `priceHbar`, `paymentPreference`, `endpoint`) to Groq's function-calling schema (`commit_seller_selection`, using configured `GROQ_MODEL` with automatic fallback to `openai/gpt-oss-120b` / `qwen/qwen3.8-27b` / `openai/gpt-oss-20b`). The prompt explicitly forbids trusting `claimedWinRate`.
3. **Deterministic Guardrail Enforcement (`backend/src/guardrails.ts`):** Even if an LLM suggests an unsafe seller or oversized trade, TypeScript guardrails independently enforce:
   - `evaluateSellerEligibility()`: rejects `status === "PRUNED"`, `cheatCount > 0`, missing `ai.endpoint`, or `verifiedWinRate < minVerifiedWinRate` (default `65%`).
   - `evaluateTradeGuardrails()`: checks live quote `priceImpactPct <= maxSlippagePct` (`1.0%`), `tradeAmount <= maxCap` (`5`), and pauses returning `NEEDS_HUMAN_APPROVAL` whenever `tradeAmount > humanApprovalThreshold` (`2`) unless explicitly approved by the user in the UI.
4. **x402 Autonomous Payment (`backend/src/x402Client.ts`, `x402Server.ts`):** Requests `GET /api/signal/:seller`, handles `HTTP 402 Payment Required`, settles `0.05 HBAR` (`HBAR_ASSET_ID = "0.0.0"`) on `hedera:testnet` via Blocky402 (`https://api.testnet.blocky402.com`) using `@x402/fetch` + `@x402/hedera`, and enforces `SpendControls.allowedAssets`.
5. **Dual-Venue Balance-Aware DEX Execution:**
   - **Hedera (`HBAR/SAUCE`):** Reads live account balances (`getHederaBalances`) and live reserves via `SaucerSwapV1RouterV3` (`0.0.19264`, using WHBAR HTS token `0.0.15058` -> `0x...3aD2` and SAUCE `0.0.1183558`), ensures HTS token association (`TokenAssociateTransaction`), computes `amountOutMin`, and executes signal-aligned `swapExactTokensForETH` (`SAUCE -> HBAR` via `AccountAllowanceApproveTransaction` on `UP` when sufficient `SAUCE` is held) or `swapExactETHForTokens` (`HBAR -> SAUCE`) via `ContractExecuteTransaction` (`backend/src/saucerswap.ts`).
   - **Base Sepolia (`ETH/USDC`):** Reads live wallet balances (`ETH`, `USDC`, `WETH`), picks the swap leg so it buys the currency forecasted to grow using held funds (`UP`: held `USDC -> WETH`; `DOWN`: held `WETH` or native `ETH -> USDC`), tries Uniswap Trading API (`/quote`, `/check_approval`, Permit2, `/swap`), and cleanly routes via official Base Sepolia (`84532`) Uniswap V3 `QuoterV2` + `SwapRouter02` when Trading API `84532` times out upstream (`backend/src/uniswap.ts`).
6. **Self-Verifying Momentum Strategy (`backend/src/sellers.ts`):** `momentum.receipts-agent.eth` samples spaced same-source Uniswap `/quote` or Coinbase `HBAR-USD` ticks (`fetchLiveMarketFeed`) and computes short-term SMA slope (`analyzePriceMomentum`), posting commitments strictly before each window opens.
7. **Immutable HCS Audit (`backend/src/buyerAgent.ts#L430-L445`):** Publishes an `AGENT_DECISION` JSON record (selected seller, rejected sellers & reasons, x402 tx hash, guardrail boolean flags, routed DEX, swap tx hash + explorer URL) back to Hedera HCS.
8. **Conversational Command Workspace & Persistent Task History (`backend/src/agentOrchestrator.ts`, `taskStore.ts`):** Routes natural-language commands or one-click Suggested Operations via `POST /api/agent/chat` and live Server-Sent Events (`POST /api/agent/chat/stream`), while persisting every task execution alongside Mirror Node records on `GET /api/tasks`.

---

## Uniswap Integration Map (Exact File Paths & Line Numbers)

All Uniswap oracle price checks and swap flows use real HTTP calls to `https://trade-api.gateway.uniswap.org/v1` and real onchain Base Sepolia (`84532`) broadcasts via `viem`:

- **`backend/src/uniswap.ts`**
  - [`L22–L40`](backend/src/uniswap.ts#L22-L40): Canonical token registry (`UNISWAP_TOKENS`) for Base Sepolia (`84532`), Ethereum Sepolia (`11155111`), and Ethereum Mainnet (`1`).
  - [`L43–L48`](backend/src/uniswap.ts#L43-L48): Official Base Sepolia (`84532`) Uniswap V3 contract registry (`BASE_SEPOLIA_UNISWAP_V3` — Factory `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24`, `QuoterV2` `0xC5290058841028F1614F3A6F0F5816cAd0df5E27`, `SwapRouter02` `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4`, fee `3000`).
  - [`L125–L152`](backend/src/uniswap.ts#L125-L152): `getBaseSepoliaBalances()` — queries live Base Sepolia `ETH`, `USDC`, and `WETH` balances before sizing/routing swaps.
  - [`L154–L214`](backend/src/uniswap.ts#L154-L214): `requestUniswapQuote()` — executes `POST /v1/quote` (`EXACT_INPUT`) with `x-api-key`, extracting output amounts, routing metadata, Permit2 `permitData`, and `priceImpactPct`.
  - [`L220–L231`](backend/src/uniswap.ts#L220-L231): `fetchUniswapEthUsdcPrice()` — live neutral ETH/USDC oracle reading `/v1/quote` on Ethereum Mainnet (`1`) deep WETH/USDC liquidity.
  - [`L249–L370`](backend/src/uniswap.ts#L249-L370): `tryTradingApiSwapBaseSepolia()` — Trading API Base Sepolia execution flow:
    - [`L262–L271`](backend/src/uniswap.ts#L262-L271): Fast fail-safe `POST /v1/quote` check (`3.5s` timeout) prior to ERC-20 approval so upstream testnet timeouts never waste Permit2 approvals.
    - [`L274–L303`](backend/src/uniswap.ts#L274-L303): `POST /v1/check_approval` + Permit2 approval broadcast via `walletClient.sendTransaction`.
    - [`L312–L324`](backend/src/uniswap.ts#L312-L324): Off-chain Permit2 EIP-712 typed-data signing (`walletClient.signTypedData`).
    - [`L326–L350`](backend/src/uniswap.ts#L326-L350): `POST /v1/swap` calldata generation + Universal Router transaction broadcast & receipt confirmation.
  - [`L376–L498`](backend/src/uniswap.ts#L376-L498): `executeDirectBaseSepoliaV3Swap()` — direct onchain Base Sepolia (`84532`) Uniswap V3 execution via `QuoterV2.quoteExactInputSingle` + `SwapRouter02.exactInputSingle` (supporting ERC-20 `USDC`/`WETH` approval and native `ETH` value swaps) when Trading API `84532` times out upstream.
  - [`L507–L599`](backend/src/uniswap.ts#L507-L599): `executeUniswapSwapBaseSepolia()` — balance-aware, signal-directed Base Sepolia swap execution (`UP`: held `USDC -> WETH`; `DOWN`: held `WETH` or native `ETH -> USDC`) returning `https://sepolia.basescan.org/tx/...`.
- **`backend/src/grader.ts`**
  - [`L51–L114`](backend/src/grader.ts#L51-L114): `captureStartPriceSnapshot()` & `captureEndPriceSnapshot()` — snapshots neutral opening and closing ETH/USDC prices via `fetchUniswapEthUsdcPrice()` to grade seller commitments without trusting self-reported metrics.
- **`backend/src/buyerAgent.ts`**
  - [`L295–L318`](backend/src/buyerAgent.ts#L295-L318): `WALLET_BALANCES` — reads live held Base Sepolia and Hedera balances and logs which held currency funds the signal-aligned buy.
  - [`L327–L330`](backend/src/buyerAgent.ts#L327-L330): Feeds live Uniswap `/quote` `priceImpactPct` into `evaluateTradeGuardrails()` (`L333–L340`).
  - [`L392–L426`](backend/src/buyerAgent.ts#L392-L426): Executes verified signal-aligned swaps (`SAUCERSWAP_HEDERA` or `UNISWAP_BASE_SEPOLIA` or `BOTH`).
  - [`L430–L445`](backend/src/buyerAgent.ts#L430-L445): Persists Uniswap & SaucerSwap transaction hashes & explorer URLs into Hedera HCS `AGENT_DECISION` audit messages.

See **[FEEDBACK.md](FEEDBACK.md)** for full Uniswap Developer API feedback.

---

## ENSv2 & Hedera Integration Highlights

- **ENSv2 Sepolia (`backend/src/ens.ts`):**
  - Parent domain: `receipts-agent.eth` (`https://sepolia.app.ens.domains/receipts-agent.eth`)
  - Deployed ENSv2 `UserRegistry` subregistry managing `momentum.receipts-agent.eth`, `random.receipts-agent.eth`, and `fakealpha.receipts-agent.eth`.
  - Records written via `@ensdomains/cli` (`set batch` / multicall) and read live via `viem` (`getEnsText`):
    `ai.capabilities`, `ai.endpoint`, `ai.hcsTopic`, `ai.price`, `ai.claimedWinRate`, `ai.verifiedWinRate`, `ai.cheatCount`, `ai.status` (`ACTIVE` | `PRUNED`), `pay.preferred` (`hedera:testnet:HBAR`), `ai.erc8004`.
- **Hedera Testnet & Blocky402 (`backend/src/hcs.ts`, `x402Server.ts`, `x402Client.ts`, `saucerswap.ts`):**
  - Live HCS Topic (`0.0.11724024`) verified on HashScan (`https://hashscan.io/testnet/topic/0.0.11724024`) storing `COMMIT`, `REVEAL`, and `AGENT_DECISION` messages.
  - Distinct Hedera Testnet seller treasury account (`0.0.11716156`) satisfying `@x402/hedera` non-self-transfer rules.
  - Real `0.05 HBAR` settlement via Blocky402 (`https://api.testnet.blocky402.com`).
  - Real `1 HBAR -> SAUCE` swap on SaucerSwap Testnet (`0.0.19264` router, `0.0.15058` WHBAR HTS token, `0.0.1183558` SAUCE).

---

## Local Setup & Run Instructions

### Prerequisites
- Node.js `>= 20` (tested on `v22.13.1`) & `npm`
- Funded Hedera Testnet ECDSA account (`portal.hedera.com`)
- Funded Ethereum Sepolia EVM wallet (`receipts-agent.eth` owner)
- API keys for [Uniswap Developer Portal](https://developers.uniswap.org/) and [Groq Console](https://console.groq.com/)

### 1. Configure Environment Variables
```powershell
cp .env.example .env
# Fill in your testnet keys & API keys in .env (never commit .env!)
```

### 2. Install & Verify Backend (`backend/`)
```powershell
cd backend
npm install
npm run typecheck
npm run build
```

Run real onchain module verification scripts (optional):
```powershell
npm run test:hcs       # Feature 1: Hedera HCS topic, SHA-256 commit/reveal & backdate catch
npm run test:x402      # Feature 2: 402 Payment Required -> Blocky402 settlement -> 200 signal
npm run test:grader    # Feature 3: Mirror Node grading + Uniswap Trading API oracle
npm run test:ens       # Feature 4: Sepolia ENSv2 subregistry + ENSIP-26/31 sync & live resolution
npm run seed:clean     # Warm up clean HCS topic rounds & sync Sepolia ENS leaderboard
npm run test:buyer     # Feature 5: Groq + ENS + x402 + Guardrails + SaucerSwap & Uniswap swaps
```

Start the Express + x402 Gateway (`http://localhost:3001`):
```powershell
npm run dev
# Or production: npm start
```

### 3. Install & Run Next.js Control Room (`web/`)
```powershell
cd web
npm install
# Configure web/.env.local if backend runs on a public URL:
# NEXT_PUBLIC_BACKEND_URL=http://localhost:3001
npm run lint
npm run build
npm run dev
```

Open `http://localhost:3000`.

---

## Deploying Publicly (Required for Live ENSv2 URL Submission)

1. **Deploy `backend/` to Railway or Render:**
   - Root Directory: `backend`
   - Build Command: `npm install && npm run build`
   - Start Command: `npm start`
   - Environment Variables: copy variables from `.env`, plus set `HEDERA_TOPIC_ID=0.0.11724024`, `X402_PAY_TO_ACCOUNT=0.0.11716156`, and `PUBLIC_BACKEND_URL=https://<your-backend-domain>`.
   - Sync ENSv2 `ai.endpoint` text records to your live `PUBLIC_BACKEND_URL` by running `PUBLIC_BACKEND_URL=https://<your-backend-domain> npm run test:ens`.
2. **Deploy `web/` to Vercel:**
   - Root Directory: `web`
   - Environment Variable: `NEXT_PUBLIC_BACKEND_URL=https://<your-backend-domain>`
   - Deploy cleanly (`next build` already configured with `turbopackPluginRuntimeStrategy: "workerThreads"`).
