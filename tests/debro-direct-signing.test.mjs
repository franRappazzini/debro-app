import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import {
  assertSignerMatches,
  assertWalletSupportsDevnet,
  classifySignResult,
  isUserRejection,
  selectSolanaWallet,
} from "../lib/debro-direct/wallet/contract.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

const signer = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const other = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

function wallet(chains = ["solana:devnet"], address = signer) {
  return {
    address,
    standardWallet: { name: "Privy embedded wallet", chains },
    marker: "raw-wallet",
  };
}

/** Run the real adapter hook with Privy/React boundaries mocked. */
function loadAdapter({ wallets = [wallet()], authenticated = true, rpcConfigured = true, signTransaction } = {}) {
  const source = ts.transpileModule(
    readFileSync(new URL("../lib/debro-direct/wallet/privy-adapter.tsx", import.meta.url), "utf8"),
    {
      compilerOptions: {
        jsx: ts.JsxEmit.ReactJSX,
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText;
  const compiled = { exports: {} };
  const calls = [];
  const signing = signTransaction ?? (async () => ({ signedTransaction: new Uint8Array() }));
  vm.runInNewContext(source, {
    exports: compiled.exports,
    module: compiled,
    Error,
    Uint8Array,
    require(name) {
      if (name === "react") {
        return {
          useCallback: (fn) => fn,
          useMemo: (fn) => fn(),
          useState: (initial) => [initial, () => {}],
        };
      }
      if (name === "@privy-io/react-auth") {
        return { usePrivy: () => ({ ready: true, authenticated, connectWallet: () => { calls.push("connect"); } }) };
      }
      if (name === "@privy-io/react-auth/solana") {
        return {
          useWallets: () => ({ wallets, ready: true }),
          useSignTransaction: () => ({
            signTransaction: (args) => { calls.push(args); return signing(args); },
          }),
        };
      }
      if (name === "../config.mts") return { DIRECT_DEVNET_CHAIN: "solana:devnet" };
      if (name === "../rpc-config.mts") {
        return {
          readDevnetRpcConfig: () => rpcConfigured
            ? { ok: true, endpoints: { httpUrl: "https://rpc.example", websocketUrl: "wss://rpc.example" } }
            : { ok: false, reason: "missing-http-url" },
        };
      }
      if (name === "./contract.mts") {
        return {
          assertSignerMatches, assertWalletSupportsDevnet, classifySignResult,
          isUserRejection, selectSolanaWallet,
        };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return { state: compiled.exports.useDirectSolanaWallet(), calls };
}

test("an embedded Privy wallet signs the exact prepared bytes on Devnet only after user action", async () => {
  const unsigned = await makeUnsignedFixture();
  const signed = Uint8Array.from(unsigned.bytes);
  signed.fill(0x33, 1, 65);
  const harness = loadAdapter({ signTransaction: async () => ({ signedTransaction: signed }) });

  assert.equal(harness.state.selected.address, signer);
  const outcome = await harness.state.sign(unsigned.bytes, signer);
  assert.equal(outcome.status, "structurally-valid-unverified", outcome.message);
  assert.equal(outcome.inspection?.cryptographicallyVerified, false);
  assert.equal(harness.calls.length, 1);
  const args = harness.calls[0];
  assert.equal(args.chain, "solana:devnet");
  assert.equal(args.wallet.marker, "raw-wallet");
  assert.ok(args.transaction instanceof Uint8Array);
  assert.deepEqual([...args.transaction], [...unsigned.bytes]);
});

test("signer, network, authentication and RPC guards all fail before calling Privy", async () => {
  const unsigned = await makeUnsignedFixture();
  const cases = [
    { options: { wallets: [wallet(["solana:devnet"], other)] }, signer, expected: /SIGNER_MISMATCH/u },
    { options: { wallets: [wallet(["solana:mainnet"])] }, signer, expected: /UNSUPPORTED_NETWORK/u },
    { options: { authenticated: false }, signer, expected: /Connect a Solana wallet first/u },
    { options: { rpcConfigured: false }, signer, expected: /RPC configuration/u },
    { options: { wallets: [] }, signer, expected: /No Solana wallet/u },
  ];
  for (const item of cases) {
    const harness = loadAdapter(item.options);
    const outcome = await harness.state.sign(unsigned.bytes, item.signer);
    assert.equal(outcome.status, "error");
    assert.match(outcome.message, item.expected);
    assert.equal(harness.calls.length, 0);
  }
});

test("rejections and unexpected wallet responses are classified inline", async () => {
  const unsigned = await makeUnsignedFixture();
  const rejection = loadAdapter({ signTransaction: async () => { throw new Error("User rejected the request"); } });
  const rejected = await rejection.state.sign(unsigned.bytes, signer);
  assert.equal(rejected.status, "rejected");
  assert.match(rejected.message, /rejected or cancelled/u);

  const rawOnly = loadAdapter({ signTransaction: async () => ({ signedTransaction: new Uint8Array(64).fill(1) }) });
  assert.equal((await rawOnly.state.sign(unsigned.bytes, signer)).status, "unsupported-wallet");

  const malformed = loadAdapter({ signTransaction: async () => ({}) });
  const outcome = await malformed.state.sign(unsigned.bytes, signer);
  assert.equal(outcome.status, "error");
  assert.match(outcome.message, /unexpected signing response/u);
});

test("no signing module exposes a send, simulate, confirm or broadcast path", () => {
  for (const path of [
    "lib/debro-direct/wallet/privy-adapter.tsx",
    "lib/debro-direct/wallet/contract.mts",
    "app/debro-direct/direct-wallet-panel.tsx",
  ]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /signAndSendTransaction\(|sendTransaction\(|simulate\(|broadcast\(|confirmTransaction\(/u, path);
  }
});
