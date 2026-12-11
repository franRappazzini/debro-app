import { isAddress } from "@solana/kit";
import { privateHeaders } from "../portfolio/api.mts";
import {
  TransferFailure, findTransferSignature, prepareTransfer, readTransferStatus, submitTransfer,
  type TransferRuntime,
} from "./transfer-preparation.mts";

const maxBody = 4_000;

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= max;
}

function base64(value: unknown): value is string {
  return typeof value === "string" && value.length >= 88 && value.length <= 1644 && value.length % 4 === 0 &&
    /^[A-Za-z0-9+/]+={0,2}$/u.test(value);
}

/**
 * One authenticated transfer endpoint. The runtime performs the wallet
 * association, balance, reservation and RPC checks; this handler validates the
 * request shape and returns a closed error vocabulary without provider detail.
 */
export async function handleTransfer(request: Request, token: string | undefined,
  loadRuntime: () => Promise<TransferRuntime | null>, allow: (userId: string) => boolean = () => true): Promise<Response> {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  if (request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json") return json({ error: "invalid_request" }, 400);
  if (!token) return json({ error: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > maxBody) return json({ error: "invalid_request" }, 400);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ error: "invalid_request" }, 400); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return json({ error: "invalid_request" }, 400);
  const { action, wallet, assetKey, amount, destination, signedTransaction, signature, blockhash, lastValidBlockHeight,
    transaction, firstSlot } = body as Record<string, unknown>;
  if (!["prepare", "submit", "status", "reconcile"].includes(String(action)) || typeof wallet !== "string" || !isAddress(wallet)) {
    return json({ error: "invalid_request" }, 400);
  }
  let runtime;
  try { runtime = await loadRuntime(); } catch { return json({ error: "unavailable" }, 503); }
  if (!runtime) return json({ error: "unavailable" }, 404);
  let identity;
  try { identity = await runtime.authorize(token, wallet); } catch { return json({ error: "unauthorized" }, 401); }
  if (!identity || identity.selectedWallet !== wallet) return json({ error: "unauthorized" }, 401);
  if (!allow(identity.userId)) return Response.json({ error: "rate_limited" }, { status: 429,
    headers: { ...privateHeaders, "Retry-After": "60" } });
  try {
    if (action === "prepare") {
      if (!text(assetKey, 64) || !text(amount, 64) || typeof destination !== "string" || !isAddress(destination) ||
          destination === wallet) return json({ error: "invalid_request" }, 400);
      return json({ transfer: await prepareTransfer(runtime, { wallet, assetKey, amount, destination }) }, 200);
    }
    if (action === "submit") {
      if (!text(assetKey, 64) || !text(amount, 64) || typeof destination !== "string" || !isAddress(destination) ||
          !base64(signedTransaction)) return json({ error: "invalid_request" }, 400);
      return json(await submitTransfer(runtime, { wallet, assetKey, amount, destination, signedTransaction }), 200);
    }
    if (action === "status") {
      if (typeof signature !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/u.test(signature) ||
          (blockhash !== undefined && (typeof blockhash !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(blockhash))) ||
          (lastValidBlockHeight !== undefined && (typeof lastValidBlockHeight !== "string" || !/^(?:0|[1-9]\d{0,19})$/u.test(lastValidBlockHeight)))) {
        return json({ error: "invalid_request" }, 400);
      }
      return json(await readTransferStatus(runtime, { signature, ...(blockhash === undefined ? {} : { blockhash }),
        ...(lastValidBlockHeight === undefined ? {} : { lastValidBlockHeight }) }), 200);
    }
    if (!base64(transaction) || !text(firstSlot, 20) || !/^(?:0|[1-9]\d{0,19})$/u.test(firstSlot) ||
        (lastValidBlockHeight !== undefined && (typeof lastValidBlockHeight !== "string" ||
          !/^(?:0|[1-9]\d{0,19})$/u.test(lastValidBlockHeight)))) {
      return json({ error: "invalid_request" }, 400);
    }
    return json(await findTransferSignature(runtime, { wallet, transaction, firstSlot,
      ...(lastValidBlockHeight === undefined ? {} : { lastValidBlockHeight }) }), 200);
  } catch (error) {
    if (error instanceof TransferFailure) {
      const status = error.code === "unauthorized" ? 401
        : error.code === "rate_limited" ? 429
        : error.code === "unavailable" || error.code === "provider_unavailable" ? 503
        : error.code === "invalid_request" ? 400 : 422;
      return json({ error: error.code }, status);
    }
    return json({ error: "unavailable" }, 503);
  }
}
