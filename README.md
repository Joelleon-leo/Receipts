# Receipts — Verifiable AI Signal Buyer Agent & Audit Protocol

> Built from scratch for **ETHGlobal Agentic Markets** (Dec 3–10, 2026) targeting **Hedera (Smartest DeFi Agent)**, **ENS (AI Agents with ENSv2)**, and **Uniswap Foundation (Build with Uniswap)**.

**Receipts makes trading-agent performance independently auditable and makes financial execution conditional on verifiable evidence.** AI signal bots frequently claim inflated `"92% win rates"` and delete losing calls off-chain. In Receipts, signal sellers **cryptographically commit canonical SHA-256 hashes of every prediction to Hedera Consensus Service (HCS)** before market windows open, charge autonomous **x402 micro-payments (`hedera:testnet:HBAR`)** via **Blocky402**, are graded by an independently reproducible verifier against live **Uniswap** & **SaucerSwap** price snapshots from **Hedera Mirror Node**, publish reputation pointers and pruning status to **ENSv2 (`receipts-agent.eth`)** on Ethereum Sepolia, and feed a **Groq + Deterministic Guardrail Buyer Agent** that executes real onchain swaps on **Base Sepolia Uniswap V3** and **Hedera SaucerSwap Testnet**.

> **Controlled Adversarial Testbed:** Because external third-party quant bots do not yet speak this commit-reveal + x402 protocol, our gateway hosts three live onchain protocol actors (`momentum` using live-feed SMA slope, `random` 50/50 baseline, and `fakealpha` as an intentional adversarial backdating bot). The Buyer Agent has **zero hardcoded winners** and dynamically selects or rejects sellers purely from live Sepolia ENSv2 & Mirror Node evidence.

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
   - `evaluateSellerEligibility()`: rejects pruned sellers, integrity flags, missing endpoints, and accuracy below the buyer's threshold. Integrity failures determine pruning. Verified directional performance is evaluated for the selected market.
   - `evaluateTradeGuardrails()`: checks live quote `priceImpactPct <= maxSlippagePct` (`1.0%`), `tradeAmount <= maxCap` (`5`), and pauses returning `NEEDS_HUMAN_APPROVAL` whenever `tradeAmount > humanApprovalThreshold` (`2`) unless explicitly approved by the user in the UI.
4. **x402 Autonomous Payment (`backend/src/x402Client.ts`, `x402Server.ts`):** Requests `GET /api/signal/:seller`, handles `HTTP 402 Payment Required`, settles `0.05 HBAR` (`HBAR_ASSET_ID = "0.0.0"`) on `hedera:testnet` via Blocky402 (`https://api.testnet.blocky402.com`) using `@x402/fetch` + `@x402/hedera`, and enforces `SpendControls.allowedAssets`.
5. **Dual-Venue Balance-Aware DEX Execution:**
   - **Hedera (`HBAR/SAUCE`):** Reads live account balances (`getHederaBalances`) and live reserves via `SaucerSwapV1RouterV3` (`0.0.19264`, using WHBAR HTS token `0.0.15058` -> `0x...3aD2` and SAUCE `0.0.1183558`), ensures HTS token association (`TokenAssociateTransaction`), computes `amountOutMin`, and executes signal-aligned `swapExactTokensForETH` (`SAUCE -> HBAR` via `AccountAllowanceApproveTransaction` on `UP` when sufficient `SAUCE` is held) or `swapExactETHForTokens` (`HBAR -> SAUCE`) via `ContractExecuteTransaction` (`backend/src/saucerswap.ts`).
   - **Base Sepolia (`ETH/USDC`):** Reads live wallet balances (`ETH`, `USDC`, `WETH`), picks the swap leg so it buys the currency forecasted to grow using held funds (`UP`: held `USDC -> WETH`; `DOWN`: held `WETH` or native `ETH -> USDC`), tries Uniswap Trading API (`/quote`, `/check_approval`, Permit2, `/swap`), and cleanly routes via official Base Sepolia (`84532`) Uniswap V3 `QuoterV2` + `SwapRouter02` when Trading API `84532` times out upstream (`backend/src/uniswap.ts`).
6. **Self-Verifying Momentum Strategy (`backend/src/sellers.ts`):** `momentum.receipts-agent.eth` samples spaced same-source Uniswap `/quote` or Coinbase `HBAR-USD` ticks (`fetchLiveMarketFeed`) and computes short-term SMA slope (`analyzePriceMomentum`), posting commitments strictly before each window opens.
7. **Two-Stage Immutable HCS Audit ([buyerAgent.ts#L483-L618](file:///d:/Documents3/Eth_online/backend/src/buyerAgent.ts#L483-L618)):** Publishes a pre-execution `AGENT_DECISION` (`stage: "INTENT"`) before DEX execution and a post-execution `AGENT_DECISION` (`stage: "RESULT"`) with the shared `decisionId`, selected/rejected sellers, x402 tx hash, guardrail boolean flags, routed DEX, and swap explorer URL back to Hedera HCS.
8. **Pair Semantics & Independent Reproducibility (`backend/src/verify-round.ts`):** `UP` consistently means the base asset appreciates (`ETH/USDC`: `UP` buys `WETH`; `HBAR/SAUCE`: `UP` buys `HBAR`), while `DOWN` rotates into the quote asset (`USDC` / `SAUCE`). Anyone can run `npm run verify:round` to independently recompute SHA-256 digests, check exact nanosecond Mirror Node timestamps, and verify Sepolia ENSv2 parity.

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
  - [`L51–L130`](backend/src/grader.ts#L51-L130): `captureStartPriceSnapshot()` & `captureEndPriceSnapshot()` — snapshots neutral opening and closing ETH/USDC (`fetchUniswapEthUsdcPrice()`) and HBAR/SAUCE (`getSaucerSwapQuote(1)`) reference prices without trusting self-reported metrics.
- **`backend/src/buyerAgent.ts`**
  - [`L314–L350`](backend/src/buyerAgent.ts#L314-L350): `WALLET_BALANCES` — reads live held Base Sepolia and Hedera balances and logs which held currency funds the signal-aligned buy.
  - [`L358–L363`](backend/src/buyerAgent.ts#L358-L363): Feeds live Uniswap `/quote` `priceImpactPct` into `evaluateTradeGuardrails()` (`L366–L373`).
  - [`L507–L541`](backend/src/buyerAgent.ts#L507-L541): Executes verified signal-aligned swaps (`SAUCERSWAP_HEDERA` or `UNISWAP_BASE_SEPOLIA` or `BOTH`).
  - [`L483–L618`](backend/src/buyerAgent.ts#L483-L618): Two-stage HCS audit (`AGENT_INTENT` + `AGENT_RESULT`) persisting transaction hashes & explorer URLs to Hedera HCS.

See **[FEEDBACK.md](FEEDBACK.md)** for full Uniswap Developer API feedback.

---

## ENSv2 & Hedera Integration Highlights

- **ENSv2 Sepolia (`backend/src/ens.ts`):**
  - Parent domain: `receipts-agent.eth` (`https://sepolia.app.ens.domains/receipts-agent.eth`)
  - Deployed ENSv2 `UserRegistry` subregistry managing `momentum.receipts-agent.eth`, `random.receipts-agent.eth`, and `fakealpha.receipts-agent.eth`.
  - Records written via `@ensdomains/cli` (`set batch` / multicall) and read live via `viem` (`getEnsText`):
    ENSIP-26 / ENSIP-31 standard keys (`agent-context`, `agent-endpoint`, `payment-preference`) alongside custom reputation & evidence-pointer keys (`ai.capabilities`, `ai.endpoint`, `ai.hcsTopic`, `ai.reputationSource`, `ai.price`, `ai.claimedWinRate`, `ai.verifiedWinRate`, `ai.cheatCount`, `ai.status`, `pay.preferred`, `ai.erc8004`).
- **Hedera Testnet & Blocky402 (`backend/src/hcs.ts`, `x402Server.ts`, `x402Client.ts`, `saucerswap.ts`):**
  - Live HCS Topic (`0.0.11724024`) verified on HashScan (`https://hashscan.io/testnet/topic/0.0.11724024`) storing `COMMIT`, `REVEAL`, and `AGENT_DECISION` messages.
  - Distinct Hedera Testnet seller treasury account (`0.0.11716156`) satisfying `@x402/hedera` non-self-transfer rules.
  - Real `0.05 HBAR` settlement via Blocky402 (`https://api.testnet.blocky402.com`).
  - Real `1 HBAR -> SAUCE` swap on SaucerSwap Testnet (`0.0.19264` router, `0.0.15058` WHBAR HTS token, `0.0.1183558` SAUCE).

---

## Using Receipts

Receipts helps a signal buyer answer three questions before spending testnet funds. Who made the forecast? Was it committed before the market window opened? Does that seller's scored history meet the buyer's policy? The DeFi agent checks the evidence, buys a qualifying signal through x402, and can execute a swap using the gateway's testnet balances.

### Explore the research desk

1. Open the hosted frontend supplied by the project team, or open `http://localhost:3000` after [starting both services locally](#local-setup--run-instructions).
2. **Overview** shows recent forecasts, provider evidence, and gateway activity. **How it works** describes the commitment, reveal, grading, and trade sequence.
3. Open **Providers** and select **ETH/USDC** or **HBAR/SAUCE**. Compare the **Directional hits** counts and **Integrity** flags. A 1/1 record represents one scored observation. Flat and ungradable rounds do not contribute to directional accuracy.
4. Open a forecast to inspect its evidence. Use **Resolve a provider** with a Sepolia ENS name such as `momentum.receipts-agent.eth` to look up the published seller records. Save a provider to revisit it from **Watchlist**.
5. Open **Decision log** and expand a recent **Buyer trade** entry. The entry shows the decision and its evidence links. Reading this history does not spend testnet funds.

### Send a testnet trading mandate

The app uses the signing accounts shown in **Gateway accounts**. A reviewer uses those provisioned testnet balances through the app. For a self-hosted copy, the operator provisions the signing accounts and funds them on the backend.

1. Open **DeFi agent**. Wait for balances and seller evidence to load. For ETH/USDC, the gateway needs Hedera Testnet HBAR for the signal and Base Sepolia ETH for gas. It also needs the input token for the forecast direction, such as USDC for an UP trade or WETH or native ETH for a DOWN trade.
2. The ETH/USDC testnet rehearsal starts with a **0.1 USDC** budget, a **40%** minimum directional accuracy, and manual approval for budgets above **2 USDC**. The 40% floor is a demo policy for the small live evidence sample. Adjust the policy in the form. The agent still requires scored calls for that market, ENS and HCS parity, and a seller without integrity flags.
3. The **Ask the agent** field starts with a trade prompt for the selected market. Leave it in place and click **Send mandate** once, or edit the prompt before submitting. **Reset to trade prompt** restores the default. The default asks the buyer to rank eligible sellers by verified accuracy in that market. A larger scored sample breaks an accuracy tie.

   > Find an eligible ETH/USDC seller using its verified forecast history. Buy one signal for up to 0.05 HBAR and follow it with one Base Sepolia Uniswap swap within my 1 USDC-equivalent budget. Show the decision and transaction links.

4. Watch **Decision receipt**. The buyer checks ENS records against Hedera history, filters sellers by market-specific results and integrity, and applies the spending policy. If the receipt requests approval, review the amount and choose **Authorize research and trade** or **Decline**. Review the receipt before retrying a request, especially if it shows an x402 payment already settled.
5. For **Executed**, open **x402 Payment** to verify the Hedera transfer and **View Swap Receipt** to verify the Base Sepolia transaction. Compare the input and output tokens and the balance change, then open **HCS Audit Proof** to inspect the logged decision.

| Selected market | UP forecast | DOWN forecast | Swap network |
| --- | --- | --- | --- |
| ETH/USDC | Buy WETH with USDC | Sell WETH or native ETH for USDC | Base Sepolia Uniswap |
| HBAR/SAUCE | Buy HBAR with SAUCE | Buy SAUCE with HBAR | Hedera Testnet SaucerSwap |

For **HBAR/SAUCE**, select that market, write **HBAR/SAUCE** in the mandate, and specify the trade budget in HBAR. The separate x402 signal payment still uses Hedera Testnet HBAR.

### Rehearse before judging

- **Collect a forecast round** publishes commitments for the selected market, waits for the price window, reveals the forecasts, grades the result, and syncs ENS. This uses real testnet transactions. Allow several minutes. New HBAR/SAUCE rounds use read-only SaucerSwap mainnet quotes over a three-minute window. Swaps remain on testnet. Earlier flat or ungradable rounds keep their original verdicts and do not count toward directional accuracy.
- **Audit providers** compares published ENS reputation with the gateway's HCS grades. Run it after collecting rounds and check the market-specific score in **Providers**.
- **Run backdating test** intentionally publishes a late FakeAlpha commitment, lets the grader flag it, and updates its ENS status. Use it when demonstrating the adversarial check. It writes testnet evidence and does not improve a seller's score.
- It is appropriate to collect and audit genuine rounds before judges arrive. Pre-running these checks builds a history and tests the refusal path. Fresh mandates use current evidence. Keep the integrity policy in place and confirm a seller actually qualifies at the intended threshold before rehearsing a paid run.
- Open the production Vercel URL from a fresh browser that can reach the Render gateway. Check balances, matching ENS grades, and the selected pair. Rehearse one small mandate and verify **both** settlement links. If no seller qualifies, the historical decision below is still available for review.

### Verify the recorded demo

In the recorded live ETH/USDC run, Random Baseline passed the policy with one scored win and zero integrity flags at execution time. The agent paid **0.05 HBAR**, received a **DOWN** signal, and swapped **0.000015848206998971 WETH** for **0.0497 USDC**. A later rehearsal completed genuine graded rounds and the agent also demonstrated refusal when no seller qualified. These runs establish that the checks and execution paths work with the observed evidence. Future outcomes depend on current scores, quotes, and balances. [Signal payment](https://hashscan.io/testnet/transaction/0.0.7162784%401796559677.668291739) · [Uniswap swap](https://base-sepolia.blockscout.com/tx/0xe0e69f85046de15780065ba46f9bb9b116a5ca00850ce47ac6f8ba16faebeec5) · [HCS decision audit](https://hashscan.io/testnet/transaction/0.0.11597993%401796559722.986028887)

### Troubleshooting

| What you see | What to check |
| --- | --- |
| Gateway accounts show **Unavailable** or the Send button stays disabled | Check the Render `/health` response, the frontend's gateway URL, and whether the gateway can read its testnet balances. Use **Retry** after connectivity returns. |
| Agent stream returns **403** | Check that `RECEIPTS_WEB_ORIGIN` on Render exactly matches the Vercel origin, including the scheme. Also check any gateway access controls. |
| Requested pair differs from selected market | Match the pair in the prompt to the **Market** field on the **DeFi agent** page. |
| **No trusted seller** | Check market-specific scored rounds, integrity flags, accuracy, and ENS parity. A lower threshold cannot give an unscored seller evidence or clear integrity flags. |
| Payment confirmed but swap missing | Read the rest of the receipt for a balance, quote, or execution error. The payment settles separately from the swap. Check the existing receipt before sending another mandate. |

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

Optional commands for live forecast evidence:
```powershell
npm run seed:clean     # Append three scheduled rounds to HEDERA_TOPIC_ID and sync the observed scores
npm run verify:round   # Independently verify Mirror Node SHA-256 proofs & ENSv2 parity
```

Start the Express + x402 Gateway (`http://localhost:3001`):
```powershell
npm run dev
# Or production: npm start
```

### 3. Install & Run Next.js Research Desk (`web/`)

Open a second terminal at the repository root.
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
   - Render supplies `PORT` and the backend binds to `0.0.0.0` automatically on Render. Remove any loopback `RECEIPTS_BIND_HOST` override. Set `RECEIPTS_WEB_ORIGIN` to the exact HTTPS origin of the judge-facing frontend.
   - Use a dedicated funded testnet signing account and restrict gateway access to the intended reviewers through your hosting proxy or private network.
   - Sync ENSv2 `ai.endpoint` text records to your live `PUBLIC_BACKEND_URL` by setting `PUBLIC_BACKEND_URL` to your gateway URL and running `npm run sync:ens` from `backend/`.
2. **Deploy `web/` to Vercel:**
   - Root Directory: `web`
   - Environment Variable: `NEXT_PUBLIC_BACKEND_URL=https://<your-backend-domain>`
   - Deploy cleanly (`next build` already configured with `turbopackPluginRuntimeStrategy: "workerThreads"`).


### Verifying a decision

Before judging, open the submitted URL from another device with access to the judge gateway. Confirm that Gateway accounts shows funded Hedera Testnet and Base Sepolia accounts. In Providers, select the market you will use and check for a seller with scored calls, an ENS score matching the gateway grade, zero integrity flags, and accuracy at or above the mandate threshold. Submit one small rehearsal mandate and confirm that the decision receipt exposes both the x402 payment and swap links. Judges submit new mandates against current seller evidence and forecasts.

The configured sellers are team-operated. Directional accuracy uses recorded market rounds. A paid signal delivery alone does not demonstrate a profitable trade. Commit timing and reveal hashes are verifiable from HCS. Market outcomes additionally depend on the gateway's benchmark observations.

Open `GET /api/benchmarks` for the captured quotes and timestamps. From the backend directory, run `npm run verify:round -- --topic <topic-id> --benchmarks <gateway-url>/api/benchmarks` to recompute scores with the published observations. Historical snapshots without capture timestamps are ungradable. Above-threshold requests pause before purchasing research. Opening a recorded decision only reads its saved evidence.

### Local DeFi agent

Open **DeFi agent** from the sidebar. It uses the gateway configured by `NEXT_PUBLIC_BACKEND_URL`, with `http://localhost:3001` as the default. The displayed testnet accounts belong to that gateway.

The backend listens on `127.0.0.1` by default outside Render. For a remote installation on another host, configure `RECEIPTS_BIND_HOST`. Set the frontend's exact `RECEIPTS_WEB_ORIGIN` for any remote installation. A remote signing gateway needs a private network or access controls at its proxy because the application has no sign-in screen. Keep signing keys on the backend.
