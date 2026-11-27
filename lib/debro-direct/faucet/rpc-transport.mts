/**
 * Thin server-only RPC transport for DeBro Direct's Devnet reads and payouts.
 *
 * It mirrors Kit 8's default HTTP transport for JSON payloads (bigints are
 * encoded as bare JSON integers and every integer token is upcast on read),
 * but inspects only the numeric HTTP status / numeric JSON-RPC error code.
 * Provider rate limits (429) become typed, closed errors *before* Kit 8 tries
 * to format an unmapped JSON-RPC code and throws an unusable TypeError.
 *
 * No URL, header, parameter, response body or error message is captured here.
 */

import "server-only";

import { createSolanaRpcFromTransport, type RpcTransport } from "@debro-direct/solana-kit";
import { FaucetRpcHttpError, FaucetRpcRateLimitError } from "./payout-diagnostics.mts";

/** Kit-compatible serialization: bigints become bare JSON integer tokens. */
function stringifyWithBigInts(value: unknown): string {
  return JSON.stringify(value, (_key, item) => typeof item === "bigint" ? { $n: item.toString() } : item)
    .replace(/\{\s*"\$n"\s*:\s*"(-?\d+)"\s*\}/gu, "$1");
}

const bigintValuePattern = /^(-?)(\d+)(?:[eE]\+?(\d+))?$/u;
const maxBigintDigits = 1000;

/**
 * Kit-compatible parsing: rewrite the raw JSON text so *every* integer token,
 * including values above Number.MAX_SAFE_INTEGER, is parsed as an exact bigint.
 */
function parseWithBigInts(text: string): unknown {
  const wrapped: string[] = [];
  let inQuote = false;
  for (let index = 0; index < text.length; index++) {
    let escaped = false;
    if (text[index] === "\\") {
      wrapped.push(text[index++]!);
      escaped = !escaped;
    }
    if (text[index] === '"') {
      wrapped.push(text[index]!);
      if (!escaped) inQuote = !inQuote;
      continue;
    }
    if (!inQuote) {
      const match = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/u.exec(text.slice(index));
      const token = match?.[0];
      if (token !== undefined && token.length > 0) {
        index += token.length - 1;
        wrapped.push(/[.eE-]/u.test(token) ? token : `{"$n":"${token}"}`);
        continue;
      }
    }
    wrapped.push(text[index]!);
  }
  return JSON.parse(wrapped.join(""), (_key, value: unknown) => {
    if (typeof value === "object" && value !== null && typeof (value as { $n?: unknown }).$n === "string") {
      const encoded = (value as { $n: string }).$n;
      const match = bigintValuePattern.exec(encoded);
      if (match === null) throw new Error("Malformed bigint value");
      const [, sign, mantissa, exponent] = match;
      if (mantissa!.length + (exponent ? Number(exponent) : 0) > maxBigintDigits) {
        throw new Error("Malformed bigint value");
      }
      return exponent
        ? BigInt(`${sign}${mantissa}`) * BigInt(10) ** BigInt(exponent)
        : BigInt(encoded);
    }
    return value;
  });
}

export function createFaucetRpcTransport(url: string): RpcTransport {
  return async <TResponse,>({ payload, signal }: Parameters<RpcTransport>[0]): Promise<TResponse> => {
    const response = await fetch(url, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json; charset=utf-8" },
      body: stringifyWithBigInts(payload),
      signal,
    });
    // Restore Kit's HTTP boundary without ever reading a provider body or
    // message on a non-2xx response.
    if (!response.ok) {
      if (response.status === 429) throw new FaucetRpcRateLimitError();
      throw new FaucetRpcHttpError(response.status);
    }
    const parsed: unknown = parseWithBigInts(await response.text());
    const error = (parsed as { readonly error?: { readonly code?: unknown } } | null)?.error;
    // Kit upcasts integer tokens to bigint, including the JSON-RPC error code.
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
