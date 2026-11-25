import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { jsx as realJsx, jsxs as realJsxs, Fragment } from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { validateDevnetRpcEndpoints } from "../lib/debro-direct/rpc-config.mts";

const HTTP = "https://rpc.devnet.example.com";
const WS = "wss://rpc.devnet.example.com";

/** Render the real provider source with only its SDK boundaries mocked. */
function loadProvider({ env = {}, appId = "synthetic-app-id" } = {}) {
  const source = ts.transpileModule(
    readFileSync(new URL("../app/auth/provider.tsx", import.meta.url), "utf8"),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  const calls = { rpcs: [], privy: [], connectors: 0 };
  const mockedProcess = { env: { ...env, NEXT_PUBLIC_PRIVY_APP_ID: appId } };
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    process: mockedProcess,
    require(name) {
      if (name === "react/jsx-runtime") {
        return { jsx: realJsx, jsxs: realJsxs, Fragment };
      }
      if (name === "@solana/kit") {
        return {
          createSolanaRpc: (url) => { calls.rpcs.push(["http", url]); return { kit: "rpc", url }; },
          createSolanaRpcSubscriptions: (url) => { calls.rpcs.push(["ws", url]); return { kit: "subscriptions", url }; },
        };
      }
      if (name === "@privy-io/react-auth") {
        return {
          PrivyProvider(props) { calls.privy.push(props); return null; },
        };
      }
      if (name === "@privy-io/react-auth/solana") {
        return { toSolanaWalletConnectors: (options) => { calls.connectors += 1; return { connectors: options }; } };
      }
      if (name.includes("debro-direct/config")) return { DIRECT_DEVNET_CHAIN: "solana:devnet" };
      if (name.includes("debro-direct/rpc-config")) {
        return {
          readDevnetRpcConfig: () => validateDevnetRpcEndpoints(
            env.NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL,
            env.NEXT_PUBLIC_SOLANA_DEVNET_WS_URL,
          ),
        };
      }
      if (name === "./config.mts") {
        return {
          privyConfig: {
            loginMethods: ["email", "google", "wallet"],
            appearance: { theme: "light", walletChainType: "solana-only" },
            externalWallets: { solana: { chain: "solana:devnet" } },
          },
        };
      }
      if (name.includes("i18n")) return { getI18n: () => ({ t: (key) => key }) };
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  const render = () => renderToStaticMarkup(
    realJsx(compiled.exports.default, { children: "protected-content" }),
  );
  return { render, calls };
}

test("PrivyProvider receives Devnet Kit 5 RPC and subscription clients from the environment", () => {
  const harness = loadProvider({
    env: { NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL: HTTP, NEXT_PUBLIC_SOLANA_DEVNET_WS_URL: WS },
  });
  assert.equal(harness.render(), "");
  assert.deepEqual(harness.calls.rpcs, [["http", HTTP], ["ws", WS]]);
  assert.equal(harness.calls.privy.length, 1);
  const config = harness.calls.privy[0].config;
  const devnet = config.solana.rpcs["solana:devnet"];
  assert.equal(devnet.rpc.url, HTTP);
  assert.equal(devnet.rpc.kit, "rpc");
  assert.equal(devnet.rpcSubscriptions.url, WS);
  assert.equal(devnet.rpcSubscriptions.kit, "subscriptions");
  assert.deepEqual(Object.keys(config.solana.rpcs), ["solana:devnet"]);
  assert.equal(config.externalWallets.solana.chain, "solana:devnet");
  assert.ok(config.externalWallets.solana.connectors);
  assert.equal(harness.calls.connectors, 1);
});

test("missing or invalid RPC variables omit rpcs instead of crashing", () => {
  for (const env of [
    {},
    { NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL: HTTP },
    { NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL: HTTP, NEXT_PUBLIC_SOLANA_DEVNET_WS_URL: "ws://insecure.example" },
    { NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL: "http://insecure.example", NEXT_PUBLIC_SOLANA_DEVNET_WS_URL: WS },
  ]) {
    const harness = loadProvider({ env });
    assert.equal(harness.render(), "");
    assert.equal(harness.calls.privy.length, 1);
    assert.equal(harness.calls.privy[0].config.solana.rpcs, undefined);
    assert.deepEqual(harness.calls.rpcs, []);
    assert.equal(harness.calls.privy[0].config.externalWallets.solana.chain, "solana:devnet");
  }
});

test("unconfigured CI build still renders children without initializing Privy", () => {
  const harness = loadProvider({ appId: "" });
  assert.equal(harness.render(), "protected-content");
  assert.equal(harness.calls.privy.length, 0);
  assert.deepEqual(harness.calls.rpcs, []);
});
