# Uniswap Developer Feedback — Receipts (ETHGlobal Agentic Markets)

- **Project:** Receipts — Verifiable AI Signal Marketplace & Guarded DeFi Agent
- **API Endpoints & Contracts Used:**
  - `POST https://trade-api.gateway.uniswap.org/v1/quote` (`backend/src/uniswap.ts#L154-L231`)
  - `POST https://trade-api.gateway.uniswap.org/v1/check_approval` (`backend/src/uniswap.ts#L274-L303`)
  - `POST https://trade-api.gateway.uniswap.org/v1/swap` (`backend/src/uniswap.ts#L326-L350`)
  - Official Base Sepolia (`84532`) Uniswap V3 `QuoterV2` (`0xC5290058841028F1614F3A6F0F5816cAd0df5E27`) & `SwapRouter02` (`0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4`) (`backend/src/uniswap.ts#L43-L48`, [`L376-L498`](backend/src/uniswap.ts#L376-L498))

---

## What Worked Well

1. **Consistent Quote Schema Across Trading API & Balance-Aware Failover:**
   Having one consistent JSON schema on `POST /v1/quote` allowed our neutral grader (`backend/src/grader.ts`) and seller momentum bot (`backend/src/sellers.ts`) to read Ethereum Mainnet (`1`) ETH/USDC pricing cleanly in ~0.5s, while our autonomous buyer agent seamlessly falls back to official Base Sepolia (`84532`) Uniswap V3 `QuoterV2` + `SwapRouter02` without ever switching target chains.
2. **Built-in Price Impact & Deterministic Guardrail Input:**
   Returning `quote.priceImpact` directly on `/v1/quote` made it straightforward to feed execution slippage into our deterministic TypeScript risk engine (`backend/src/guardrails.ts`) before committing swaps onchain.
3. **EVM `SwapRouter02` + Trading API Compatibility on Base Sepolia (`84532`):**
   Official Base Sepolia Uniswap V3 contracts (`QuoterV2` + `SwapRouter02` on the `USDC/WETH` fee `3000` pool) enabled both ERC-20 `USDC -> WETH` (`UP` signal) and native `ETH` / `WETH -> USDC` (`DOWN` signal) execution strictly on Base Sepolia (`84532`).

---

## Pain Points & Friction Encountered During Live Implementation

1. **Base Sepolia (`84532`) Persistent `UpstreamTimeoutError` (`HTTP 404`):**
   - **What happened:** Requests to `POST /v1/quote` on Base Sepolia (`chainId: 84532`) for canonical USDC (`0x036CbD53842c5426634e7929541eC2318f3dCF7e`) <-> WETH (`0x4200000000000000000000000000000000000006`) consistently returned after long upstream waits:
     `404 {"errorCode":"UpstreamTimeoutError","detail":"A routing dependency timed out or failed; the request may succeed on retry."}`
   - **Impact:** Initially slowed x402 paid signal delivery (>90s timeouts inside market data fetches) and pushed early builds toward Ethereum Sepolia fallbacks. We resolved both by reading `fetchUniswapEthUsdcPrice()` directly from Mainnet (`1`) `/v1/quote`, reordering Trading API `/quote` (3.5s timeout) ahead of `/check_approval`, and implementing `executeDirectBaseSepoliaV3Swap()` directly against Base Sepolia V3 `QuoterV2` + `SwapRouter02` (`backend/src/uniswap.ts#L376-L599`).
   - **Suggestion:** Surface testnet routing status/health in `/v1` or developer dashboard headers (`testnet` liquidity status) so agents don't mistake an upstream testnet router outage for an invalid token pair or burn gas on Permit2 approvals first.

2. **`permitData.types` Includes `EIP712Domain` (Breaks Strict `viem` Clients):**
   - **What happened:** When `permitData` is returned for ERC-20 Permit2 flows, `permitData.types` includes `EIP712Domain`. Modern EVM libraries like `viem` (`walletClient.signTypedData`) compute domain separator internally and reject/mis-hash typed payloads unless `EIP712Domain` is manually deleted first (`backend/src/uniswap.ts#L314-L323`).
   - **Suggestion:** Document a first-class `viem` snippet (explicitly showing `delete types.EIP712Domain` and picking the non-domain primary type) in the Trading API quickstart alongside `ethers`.

3. **Undocumented `routingPreference` Validation & Payload Shape Expectations:**
   - **What happened:** Passing `"CLASSIC"` as `routingPreference` returned `HTTP 400 "routingPreference must be one of [BEST_PRICE, FASTEST]"`, whereas `protocols` vs `routingPreference` interaction on testnets was only discovered via runtime error responses. Likewise, `/v1/swap` expects the nested `quote` object (`data.quote`) rather than the outer `/v1/quote` envelope when passing unwrapped responses.
   - **Suggestion:** Publish OpenAPI/JSON Schema examples showing exact request bodies for `POST /v1/quote` -> `POST /v1/swap` across `CLASSIC` / `BEST_PRICE` / `FASTEST` and native ETH vs ERC-20 Permit2 flows.
