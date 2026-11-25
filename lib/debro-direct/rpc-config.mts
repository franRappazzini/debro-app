/**
 * Devnet RPC endpoints for DeBro Direct come exclusively from public environment
 * variables. Nothing here hardcodes an endpoint, and validation is pure so it can
 * be used by the client provider, the server-only read layer and tests alike.
 *
 * A missing or invalid value is returned as a typed failure instead of thrown at
 * import time: offline builds stay green, and signing/read paths fail closed.
 */

export interface DevnetRpcEndpoints {
  readonly httpUrl: string;
  readonly websocketUrl: string;
}

export type DevnetRpcConfigError =
  | "missing-http-url"
  | "invalid-http-url"
  | "missing-websocket-url"
  | "invalid-websocket-url";

export type DevnetRpcConfigResult =
  | { readonly ok: true; readonly endpoints: DevnetRpcEndpoints }
  | { readonly ok: false; readonly reason: DevnetRpcConfigError };

function isSecureUrl(value: string, protocol: "https:" | "wss:"): boolean {
  if (value.length === 0 || /\s/u.test(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    parsed.protocol === protocol &&
    parsed.hostname.length > 0 &&
    // Never accept embedded credentials: these variables are public by design.
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.hash === ""
  );
}

/** Validate the two endpoint shapes. Generic reasons avoid echoing raw values. */
export function validateDevnetRpcEndpoints(
  httpUrl: string | null | undefined,
  websocketUrl: string | null | undefined,
): DevnetRpcConfigResult {
  const http = typeof httpUrl === "string" ? httpUrl.trim() : "";
  const websocket = typeof websocketUrl === "string" ? websocketUrl.trim() : "";

  if (http.length === 0) return { ok: false, reason: "missing-http-url" };
  if (!isSecureUrl(http, "https:")) return { ok: false, reason: "invalid-http-url" };
  if (websocket.length === 0) return { ok: false, reason: "missing-websocket-url" };
  if (!isSecureUrl(websocket, "wss:")) return { ok: false, reason: "invalid-websocket-url" };

  return { ok: true, endpoints: { httpUrl: http, websocketUrl: websocket } };
}

/**
 * Read the public environment variables explicitly. Next.js inlines these
 * `NEXT_PUBLIC_*` member expressions into client bundles and Vercel injects them
 * into server route handlers at request time.
 */
export function readDevnetRpcConfig(): DevnetRpcConfigResult {
  return validateDevnetRpcEndpoints(
    process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL,
    process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL,
  );
}
