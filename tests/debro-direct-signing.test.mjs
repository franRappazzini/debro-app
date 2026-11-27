import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import ts from "typescript";
import vm from "node:vm";
import { generateKeyPair, signBytes } from "@solana/kit";
import {
  assertSignerMatches,
  assertWalletCanSignV0,
  assertWalletSupportsDevnet,
  classifySignResult,
  isUserRejection,
  selectSolanaWallet,
} from "../lib/debro-direct/wallet/contract.mts";
import {
  assertWalletCanSignV0 as assertCapabilitiesCanSignV0,
  readStandardWalletCapabilities,
} from "../lib/debro-direct/wallet/capabilities.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

const signer = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const other = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

function wallet({ chains = ["solana:devnet"], address = signer, featureVersions = ["legacy", 0],
  hasFeature = true, embedded = false } = {}) {
  return {
    address,
    standardWallet: {
      name: embedded ? "Privy embedded wallet" : "External wallet",
      chains,
      isPrivyWallet: embedded,
      features: hasFeature
        ? { "solana:signTransaction": { signTransaction: async () => {}, supportedTransactionVersions: featureVersions } }
        : {},
    },
    marker: "raw-wallet",
  };
}

/** Run the real adapter hook with Privy/React boundaries mocked. */
function loadAdapter({ wallets: sourceWallets = [wallet({ embedded: true })], authenticated = true, rpcConfigured = true,
  signTransaction, directSign } = {}) {
  const wallets = sourceWallets.map((item) => ({ ...item }));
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
        const direct = async (args) => {
          calls.push({ path: "standard", args });
          if (directSign) return directSign(args);
          return { signedTransaction: new Uint8Array() };
        };
        for (const item of wallets) item.signTransaction = direct;
        return {
          useWallets: () => ({ wallets, ready: true }),
          useSignTransaction: () => ({
            signTransaction: (args) => { calls.push({ path: "hook", args }); return signing(args); },
          }),
          ConnectedStandardSolanaWallet: class {},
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
          assertSignerMatches, assertWalletSupportsDevnet, assertWalletCanSignV0, classifySignResult,
          isUserRejection, selectSolanaWallet,
        };
      }
      if (name === "./capabilities.mts") {
        return { readStandardWalletCapabilities, assertWalletCanSignV0: assertCapabilitiesCanSignV0 };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  return { state: compiled.exports.useDirectSolanaWallet(), calls };
}

/** Generate a real Ed25519 keypair and sign the exact compiled message bytes. */
async function signWithGeneratedKey(unsigned) {
  const { privateKey, publicKey } = await generateKeyPair();
  const rawPublic = await crypto.subtle.exportKey("raw", publicKey);
  const signature = await signBytes(privateKey, unsigned.bytes.subarray(65));
  const signed = Uint8Array.from(unsigned.bytes);
  signed.set(signature, 1);
  return { signature, address: base58FromBytes(new Uint8Array(rawPublic)), signed };
}

function base58FromBytes(bytes) {
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let out = "";
  while (value > 0n) { out = ALPHABET[Number(value % 58n)] + out; value /= 58n; }
  let zeros = 0;
  for (const byte of bytes) { if (byte !== 0) break; zeros += 1; }
  return "1".repeat(zeros) + out;
}

test("an embedded Privy wallet signs via the hook; only a verified response is accepted", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address, embedded: true })],
    signTransaction: async () => ({ signedTransaction: key.signed }),
  });

  assert.equal(harness.state.selected.address, key.address);
  const outcome = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.ok(outcome.signed, "a verified broadcastable wire is returned");
  assert.deepEqual([...outcome.signed], [...key.signed]);
  assert.equal(harness.calls.length, 1, "the official hook is used for embedded wallets");
  const call = harness.calls[0];
  assert.equal(call.path, "hook");
  assert.equal(call.args.chain, "solana:devnet");
  assert.equal(call.args.wallet.marker, "raw-wallet");
  assert.deepEqual([...call.args.transaction], [...unsigned.bytes]);
});

test("a supported external wallet signs directly via the solana:signTransaction wrapper", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  let directArgs = null;
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address })],
    directSign: async (args) => {
      directArgs = args;
      return { signedTransaction: key.signed };
    },
  });
  const outcome = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.equal(harness.calls.length, 1);
  assert.equal(harness.calls[0].path, "standard");
  assert.equal(directArgs.chain, "solana:devnet");
  assert.deepEqual([...directArgs.transaction], [...unsigned.bytes]);
});

test("a raw 64-byte signature from a sign-only wallet is rebuilt and verified", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address })],
    directSign: async () => ({ signedTransaction: key.signature }),
  });
  const outcome = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.ok(outcome.signed);
  assert.deepEqual([...outcome.signed.subarray(65)], [...unsigned.bytes.subarray(65)]);
  assert.deepEqual([...outcome.signed.subarray(1, 65)], [...key.signature]);
});

test("a signature from the wrong key is rejected even when the wire is structurally valid", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address })],
    directSign: async () => ({ signedTransaction: key.signed }),
  });
  // The adapter's exact-signer guard also rejects a mismatched selection, so a
  // direct classify call proves the cryptographic rejection independently.
  const direct = await classifySignResult(key.signed, unsigned.bytes, other);
  assert.equal(direct.status, "invalid-signature");
  assert.equal(direct.signed, undefined);
  const guarded = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(guarded.status, "verified");
  assert.equal((await harness.state.sign(unsigned.bytes, other)).status, "error");
});

test("a modified message is rejected even if a valid signature is supplied", async () => {
  const unsigned = await makeUnsignedFixture();
  const tampered = Uint8Array.from(unsigned.bytes);
  tampered[tampered.length - 1] ^= 0xff;
  const key = await signWithGeneratedKey(unsigned);
  const outcome = await classifySignResult(key.signed, tampered, key.address);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.signed, undefined);
  const rawOutcome = await classifySignResult(key.signature, tampered, key.address);
  assert.notEqual(rawOutcome.status, "verified");
  assert.equal(rawOutcome.signed, undefined);
});

test("malformed responses and unsupported capabilities fail before any signature is trusted", async () => {
  const unsigned = await makeUnsignedFixture();
  const malformed = loadAdapter({ signTransaction: async () => ({}) });
  const outcome = await malformed.state.sign(unsigned.bytes, signer);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.code, "malformed-response");

  const cases = [
    { options: { wallets: [wallet({ hasFeature: false })] }, code: "unsupported-feature" },
    { options: { wallets: [wallet({ featureVersions: ["legacy"] })] }, code: "unsupported-version" },
    { options: { wallets: [wallet({ featureVersions: [] })] }, code: "unsupported-version" },
    { options: { wallets: [wallet({ chains: ["solana:mainnet"] })] }, code: "unsupported-network" },
  ];
  for (const item of cases) {
    const harness = loadAdapter(item.options);
    const result = await harness.state.sign(unsigned.bytes, signer);
    assert.equal(result.status, "error");
    assert.equal(result.code, item.code, "a closed code drives the actionable UI copy");
    assert.equal(result.message, "Signing was blocked by a wallet capability guard.", "no raw error text");
    assert.equal(harness.calls.length, 0, "no signature request is sent for an unsupported wallet");
  }
});

test("signer, network, authentication and RPC guards all fail before calling Privy", async () => {
  const unsigned = await makeUnsignedFixture();
  const cases = [
    { options: { wallets: [wallet({ address: other })] }, signer, code: "signer-mismatch" },
    { options: { wallets: [wallet({ chains: ["solana:mainnet"] })] }, signer, code: "unsupported-network" },
    { options: { authenticated: false }, signer, code: "wallet-error" },
    { options: { rpcConfigured: false }, signer, code: "wallet-error" },
    { options: { wallets: [] }, signer, code: "wallet-error" },
  ];
  for (const item of cases) {
    const harness = loadAdapter(item.options);
    const outcome = await harness.state.sign(unsigned.bytes, item.signer);
    assert.equal(outcome.status, "error");
    assert.equal(outcome.code, item.code);
    assert.equal(harness.calls.length, 0);
  }
});

test("user rejection is classified and nothing is returned as usable", async () => {
  const unsigned = await makeUnsignedFixture();
  const rejection = loadAdapter({
    wallets: [wallet({ embedded: true })],
    signTransaction: async () => { throw new Error("User rejected the request"); },
  });
  const rejected = await rejection.state.sign(unsigned.bytes, signer);
  assert.equal(rejected.status, "rejected", rejected.message);
  assert.match(rejected.message, /rejected or cancelled/u);
  assert.equal(rejected.signed, undefined);

  const directRejection = loadAdapter({
    wallets: [wallet()],
    directSign: async () => { throw new Error("User rejected the request"); },
  });
  const direct = await directRejection.state.sign(unsigned.bytes, signer);
  assert.equal(direct.status, "rejected", direct.message);
  assert.equal(direct.signed, undefined);
});

test("capability flags are derived from the standard wallet feature and chain list", () => {
  const capable = readStandardWalletCapabilities(wallet().standardWallet);
  assert.deepEqual(capable, {
    hasSignTransactionFeature: true,
    transactionVersionSupport: "legacy-and-v0",
    supportsDevnetChain: true,
    isEmbeddedPrivyWallet: false,
  });
  assert.equal(readStandardWalletCapabilities(wallet({ featureVersions: ["legacy"] }).standardWallet).transactionVersionSupport, "legacy-only");
  assert.equal(readStandardWalletCapabilities(wallet({ hasFeature: false }).standardWallet).hasSignTransactionFeature, false);
  assert.equal(readStandardWalletCapabilities(wallet({ chains: ["solana:mainnet"] }).standardWallet).supportsDevnetChain, false);
  assert.doesNotThrow(() => assertWalletCanSignV0({ address: signer, chains: [], source: "", capabilities: capable }));
  assert.throws(() => assertWalletCanSignV0({ address: signer, chains: [], source: "", capabilities: {
    hasSignTransactionFeature: false, transactionVersionSupport: "legacy-and-v0", supportsDevnetChain: true,
    isEmbeddedPrivyWallet: false,
  } }), /UNSUPPORTED_SIGNING_FEATURE/u);
});

test("no signing module exposes a send, simulate, confirm or broadcast path", () => {
  for (const path of [
    "lib/debro-direct/wallet/privy-adapter.tsx",
    "lib/debro-direct/wallet/contract.mts",
    "lib/debro-direct/wallet/capabilities.mts",
    "lib/debro-direct/wallet/signature.mts",
    "app/debro-direct/direct-wallet-panel.tsx",
  ]) {
    const source = readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    assert.doesNotMatch(source, /signAndSendTransaction\(|sendTransaction\(|simulate\(|broadcast\(|confirmTransaction\(/u, path);
  }
});
