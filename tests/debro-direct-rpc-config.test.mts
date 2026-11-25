import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  readDevnetRpcConfig,
  validateDevnetRpcEndpoints,
} from "../lib/debro-direct/rpc-config.mts";

const HTTP = "https://api.devnet.solana.com";
const WS = "wss://api.devnet.solana.com";

test("valid HTTPS and WSS endpoints are accepted and trimmed", () => {
  assert.deepEqual(validateDevnetRpcEndpoints(HTTP, WS), {
    ok: true,
    endpoints: { httpUrl: HTTP, websocketUrl: WS },
  });
  assert.deepEqual(validateDevnetRpcEndpoints(`  ${HTTP}  `, `\t${WS}\n`), {
    ok: true,
    endpoints: { httpUrl: HTTP, websocketUrl: WS },
  });
  assert.deepEqual(validateDevnetRpcEndpoints("https://rpc.example.com/route?key=public", "wss://rpc.example.com/socket"), {
    ok: true,
    endpoints: {
      httpUrl: "https://rpc.example.com/route?key=public",
      websocketUrl: "wss://rpc.example.com/socket",
    },
  });
});

test("missing endpoints fail closed with distinct reasons", () => {
  assert.deepEqual(validateDevnetRpcEndpoints(undefined, undefined), { ok: false, reason: "missing-http-url" });
  assert.deepEqual(validateDevnetRpcEndpoints("", WS), { ok: false, reason: "missing-http-url" });
  assert.deepEqual(validateDevnetRpcEndpoints(HTTP, null), { ok: false, reason: "missing-websocket-url" });
  assert.deepEqual(validateDevnetRpcEndpoints("   ", WS), { ok: false, reason: "missing-http-url" });
  assert.deepEqual(validateDevnetRpcEndpoints(HTTP, "   "), { ok: false, reason: "missing-websocket-url" });
});

test("non-secure, malformed or credential-bearing endpoints are rejected", () => {
  for (const value of ["http://api.devnet.solana.com", "ws://api.devnet.solana.com", "not-a-url", "https://", "https://host with space", "https://user:pass@host.example", "https://host.example#fragment"]) {
    assert.deepEqual(validateDevnetRpcEndpoints(value, WS), { ok: false, reason: "invalid-http-url" }, value);
  }
  for (const value of ["wss://host.example#fragment", "wss://user:pass@host.example", "https://host.example", "wss://", "wss://bad host"]) {
    assert.deepEqual(validateDevnetRpcEndpoints(HTTP, value), { ok: false, reason: "invalid-websocket-url" }, value);
  }
});

test("configuration is read explicitly from the two public environment variables", () => {
  const previousHttp = process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL;
  const previousWs = process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL;
  try {
    delete process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL;
    delete process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL;
    assert.deepEqual(readDevnetRpcConfig(), { ok: false, reason: "missing-http-url" });

    process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL = "http://not-secure.example";
    assert.deepEqual(readDevnetRpcConfig(), { ok: false, reason: "invalid-http-url" });

    process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL = HTTP;
    assert.deepEqual(readDevnetRpcConfig(), { ok: false, reason: "missing-websocket-url" });

    process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL = "wss://user:secret@host.example";
    assert.deepEqual(readDevnetRpcConfig(), { ok: false, reason: "invalid-websocket-url" });

    process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL = WS;
    assert.deepEqual(readDevnetRpcConfig(), {
      ok: true,
      endpoints: { httpUrl: HTTP, websocketUrl: WS },
    });
  } finally {
    if (previousHttp === undefined) delete process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL;
    else process.env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL = previousHttp;
    if (previousWs === undefined) delete process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL;
    else process.env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL = previousWs;
  }
});

test("no application RPC endpoint is hardcoded in config or the provider", () => {
  const root = new URL("../", import.meta.url);
  for (const path of ["lib/debro-direct/config.mts", "app/auth/provider.tsx"]) {
    const source = readFileSync(new URL(path, root), "utf8");
    assert.doesNotMatch(source, /api\.devnet\.solana\.com|https:\/\/|wss:\/\//u, path);
  }
});
