import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { isDevnetGenesisHash } from "../lib/debro-direct/config.mts";
import { formatAtomsDisplay } from "../lib/debro-direct/view.mts";

const HTTP = "https://rpc.devnet.example.com";
const GENESIS = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

/** Transpile the real server module with only the Kit 8 / SDK boundary mocked. */
function loadRead({ httpUrl = HTTP, genesisHash = GENESIS } = {}) {
  const source = ts.transpileModule(
    readFileSync(new URL("../lib/debro-direct/read.mts", import.meta.url), "utf8"),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  const calls = { rpcUrls: [], genesisRequests: 0 };
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    require(name) {
      if (name === "server-only") return {};
      if (name.includes("debro-direct/solana-kit")) {
        return {
          address: (value) => value,
          createSolanaRpc: (url) => {
            calls.rpcUrls.push(url);
            return {
              getGenesisHash: () => ({
                send: async () => { calls.genesisRequests += 1; return genesisHash; },
              }),
            };
          },
        };
      }
      if (name.includes("@debro-direct/sdk")) {
        return {
          DEVNET_PROGRAM_ID: "debNap92avBR7XyNqzy59U78UsE62bjzcAThWRwFvRk",
          DeBroError: class DeBroError extends Error { constructor(code) { super(code); this.code = code; } },
          getMarket: async () => ({}),
          listOpenOrders: async () => [],
          prepareMakerOnboarding: async () => ({}),
        };
      }
      if (name === "./config.mts") return { isDevnetGenesisHash };
      if (name === "./rpc-config.mts") {
        return {
          readDevnetRpcConfig: () => httpUrl
            ? { ok: true, endpoints: { httpUrl, websocketUrl: "wss://rpc.devnet.example.com" } }
            : { ok: false, reason: "invalid-http-url" },
        };
      }
      if (name === "./view.mts") return { formatAtomsDisplay };
      if (name === "./faucet/rpc-transport.mts") {
        return {
          createFaucetRpc: (url) => {
            calls.rpcUrls.push(url);
            return {
              getGenesisHash: () => ({
                send: async () => { calls.genesisRequests += 1; return genesisHash; },
              }),
            };
          },
        };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return { api: compiled.exports, calls };
}

test("server-side reads create their Kit 8 client from the configured endpoint", () => {
  const { api, calls } = loadRead();
  const rpc = api.createDevnetRpc();
  assert.deepEqual(calls.rpcUrls, [HTTP]);
  assert.equal(typeof rpc.getGenesisHash, "function");
});

test("missing or invalid server RPC configuration fails closed before client creation", () => {
  const { api, calls } = loadRead({ httpUrl: null });
  assert.throws(() => api.createDevnetRpc(), /Devnet RPC configuration unavailable: invalid-http-url/u);
  assert.deepEqual(calls.rpcUrls, []);
});

test("the configured endpoint cannot bypass Devnet genesis validation", async () => {
  const good = loadRead();
  assert.equal(await good.api.assertDevnetRpc(good.api.createDevnetRpc()), GENESIS);
  const bad = loadRead({ genesisHash: "mainnet-genesis" });
  await assert.rejects(
    bad.api.assertDevnetRpc(bad.api.createDevnetRpc()),
    /Refusing non-Devnet RPC/u,
  );
});

test("the server layer no longer imports or hardcodes the SDK fixed endpoint", () => {
  const source = readFileSync(new URL("../lib/debro-direct/read.mts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /DEVNET_RPC_URL|https:\/\/|api\.devnet\.solana\.com/u);
  assert.match(source, /readDevnetRpcConfig\(\)/u);
});
