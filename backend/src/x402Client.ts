import { x402Client } from "@x402/core/client";
import { decodePaymentResponseHeader } from "@x402/core/http";
import type { Network } from "@x402/core/types";
import { wrapFetchWithPayment } from "@x402/fetch";
import {
  HBAR_ASSET_ID,
  HEDERA_TESTNET_CAIP2,
  PrivateKey as X402HederaPrivateKey,
  createClientHederaSigner,
} from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { getHederaConfig } from "./config.js";
import { buildHashScanTxUrl } from "./hcs.js";
import type { Direction, HcsSubmitResult, MarketPair, SellerId } from "./types.js";

function parseX402HederaPrivateKey(rawKey: string): X402HederaPrivateKey {
  const trimmed = rawKey.trim();
  const noPrefix = trimmed.startsWith("0x") ? trimmed.slice(2) : trimmed;
  if (noPrefix.startsWith("302e") || noPrefix.startsWith("3030") || noPrefix.length > 64) {
    return X402HederaPrivateKey.fromStringDer(noPrefix);
  }
  return X402HederaPrivateKey.fromStringECDSA(noPrefix);
}

export interface UnlockedSignalResponse {
  ok: boolean;
  paidVia: string;
  facilitator: string;
  priceHbar: number;
  signal: {
    sellerId: SellerId;
    ensName: string;
    windowId: string;
    pair: MarketPair;
    direction: Direction;
    targetMovePct: number;
    rationale: string;
    commitmentHash: string;
    salt: string;
    windowStartIso: string;
    windowEndIso: string;
    commitTx: HcsSubmitResult;
  };
}

export interface PaidSignalResult {
  payload: UnlockedSignalResponse;
  settlement: {
    success: boolean;
    transaction: string;
    network: string;
    payer?: string;
    hashScanTxUrl: string | null;
  } | null;
}

export function createHederaX402Fetch(): typeof globalThis.fetch {
  const cfg = getHederaConfig();
  const privateKey = parseX402HederaPrivateKey(cfg.privateKey);
  const signer = createClientHederaSigner(cfg.accountId, privateKey, {
    network: HEDERA_TESTNET_CAIP2,
  });

  const client = x402Client.fromConfig({
    schemes: [
      {
        network: HEDERA_TESTNET_CAIP2 as Network,
        client: new ExactHederaScheme(signer),
      },
    ],
    spendControls: {
      allowedAssets: [
        {
          network: HEDERA_TESTNET_CAIP2 as Network,
          asset: HBAR_ASSET_ID,
          // Guardrail: cap single x402 payment at 1 HBAR (100,000,000 tinybars)
          maxAmountPerPayment: "100000000",
        },
      ],
    },
  });

  return wrapFetchWithPayment(globalThis.fetch, client);
}

/**
 * Pays an x402-gated signal endpoint on hedera:testnet via Blocky402 and returns
 * both the unlocked signal and the real Hedera settlement receipt.
 */
export async function payAndFetchSignal(signalUrl: string): Promise<PaidSignalResult> {
  const paidFetch = createHederaX402Fetch();
  let response: Response | undefined;
  let lastDecodedErr = "";

  for (let attempt = 0; attempt < 2; attempt++) {
    response = await paidFetch(signalUrl, {
      method: "GET",
      headers: { accept: "application/json" },
    });

    if (response.ok) break;

    const rawPayHeader =
      response.headers.get("PAYMENT-RESPONSE") ??
      response.headers.get("X-PAYMENT-RESPONSE");
    if (rawPayHeader) {
      try {
        const decoded = decodePaymentResponseHeader(rawPayHeader) as unknown as {
          success?: boolean;
          transaction?: string;
          errorReason?: string;
          errorMessage?: string;
        };
        lastDecodedErr = decoded.errorMessage || decoded.errorReason || "";
        const canRetryTransient =
          response.status === 402 &&
          !decoded.success &&
          !decoded.transaction &&
          (lastDecodedErr.includes("fetch failed") || lastDecodedErr.includes("timeout"));
        if (canRetryTransient && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1200));
          continue;
        }
      } catch {
        // Ignore malformed header
      }
    }

    if (response.status >= 500 && attempt === 0) {
      await new Promise((r) => setTimeout(r, 1000));
      continue;
    }
    break;
  }

  if (!response || !response.ok) {
    const errBody = response ? await response.text() : "No HTTP response";
    throw new Error(
      `x402 paid request failed with HTTP ${response?.status ?? 500}${lastDecodedErr ? ` (${lastDecodedErr})` : ""}: ${errBody}`
    );
  }

  const paymentHeader =
    response.headers.get("PAYMENT-RESPONSE") ??
    response.headers.get("X-PAYMENT-RESPONSE");

  let settlement: PaidSignalResult["settlement"] = null;
  if (paymentHeader) {
    const decoded = decodePaymentResponseHeader(paymentHeader);
    settlement = {
      success: decoded.success,
      transaction: decoded.transaction,
      network: decoded.network,
      ...(decoded.payer ? { payer: decoded.payer } : {}),
      hashScanTxUrl: decoded.transaction ? buildHashScanTxUrl(decoded.transaction) : null,
    };
  }

  const payload = (await response.json()) as UnlockedSignalResponse;
  return { payload, settlement };
}
