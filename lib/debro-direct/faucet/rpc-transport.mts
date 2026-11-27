/**
 * Thin server-only RPC transport for DeBro Direct's Devnet reads and payouts.
 *
 * It mirrors Kit 8's default HTTP transport byte-for-byte for JSON payloads
 * (bigints are encoded as bare JSON integers and integers are upcast on read),
 * but inspects only the numeric `error.code` of a JSON-RPC response. Provider
 * rate limits (429) are converted into a typed, closed error *before* Kit 8
 * tries to format the unmapped code and throws an unusable TypeError.
 *
 * No URL, header, parameter, response body or error message is captured here.
 */

import "server-only";

import { createSolanaRpcFromTransport, type RpcTransport } from "@debro-direct/solana-kit";
import { FaucetRpcRateLimitError } from "./payout-diagnostics.mts";

/** Kit-compatible serialization: bigints become bare JSON integer tokens. */
function stringifyWithBigInts(value: unknown): string {
  return JSON.stringify(value, (_key, item) => typeof item === "bigint" ? { $n: item.toString() } : item)
    .replace(/\{\s*"\$n"\s*:\s*"(-?\d+)"\s*\}/gu, "$1");
}

/** Kit-compatible response parsing: integer tokens are upcast to bigint. */
function parseWithBigInts(text: string): unknown {
  return JSON.parse(text, (_key, value) =>
    typeof value === "number" && Number.isSafeInteger(value) ? BigInt(value) : value);
}

export function createFaucetRpcTransport(url: string): RpcTransport {
  return async <TResponse,>({ payload, signal }: Parameters<RpcTransport>[0]): Promise<TResponse> => {
    const response = await fetch(url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json; charset=utf-8" },
      body: stringifyWithBigInts(payload),
      signal,
    });
    const parsed: unknown = parseWithBigInts(await response.text());
    const error = (parsed as { readonly error?: { readonly code?: unknown } } | null)?.error;
    // Kit upcasts every integer token to bigint, including the error code.
    if (Number((error as { readonly code?: unknown } | undefined)?.code) === 429) {
      throw new FaucetRpcRateLimitError();
    }
    return parsed as TResponse;
  };
}

/** Kit 8 RPC client with closed-code rate-limit detection on every request. */
export function createFaucetRpc(url: string) {
  return createSolanaRpcFromTransport(createFaucetRpcTransport(url));
}
