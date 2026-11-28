import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import ts from "typescript";
import vm from "node:vm";
import { generateKeyPair, signBytes } from "@solana/kit";
import {
  assertSignerMatches,
  assertWalletCanSignV0,
  assertWalletSupportsDevnet,
  classifySignResult,
  extractSignedTransaction,
  isUserRejection,
  selectSolanaWallet,
} from "../lib/debro-direct/wallet/contract.mts";
import { describeWireResponse } from "../lib/debro-direct/wire.mts";
import {
  assertWalletCanSignV0 as assertCapabilitiesCanSignV0,
  readStandardWalletCapabilities,
} from "../lib/debro-direct/wallet/capabilities.mts";
import { verifiedTradeSignature, withCanonicalComputeBudget } from "../lib/debro-direct/trading-wire.mts";
import { makeFillFixture, makeUnsignedFixture } from "./fixtures/debro-direct.mts";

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

/**
 * Run the real adapter hook with Privy/React boundaries mocked. Every wallet,
 * including external ones, is expected to use the documented hook. The mock
 * standard wallet's direct method records any forbidden bypass.
 */
function loadAdapter({ wallets: sourceWallets = [wallet({ embedded: true })], authenticated = true, rpcConfigured = true,
  signTransaction, scenario } = {}) {
  const wallets = sourceWallets.map((item) => ({ ...item }));
  const linked = (addr, walletClientType = "privy") => ({ type: "wallet", chainType: "solana", address: addr, walletClientType });
  const sdk = scenario ?? { wallets, ready: true, walletsReady: true,
    user: { id: "wallet-user", email: {}, linkedAccounts: wallets.map(item => linked(item.address)) } };
  const state = [];
  const timers = [];
  const effects = [];
  let index = 0;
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
    ArrayBuffer,
    JSON,
    Set,
    setTimeout(fn, delay) { const timer = { fn, delay }; timers.push(timer); return timer; },
    clearTimeout(timer) { if (timer) timer.cancelled = true; },
    require(name) {
      if (name === "react/jsx-runtime") return {};
      if (name === "react") {
        return {
          useCallback: (fn) => fn,
          useMemo: (fn) => fn(),
          createContext: () => ({}),
          useEffect: fn => effects.push(fn),
          useLayoutEffect: fn => effects.push(fn),
          useRef(initial) { const i = index++; return state[i] ??= { current: initial }; },
          useState(initial) {
            const i = index++;
            if (!(i in state)) state[i] = initial;
            return [state[i], value => { state[i] = typeof value === "function" ? value(state[i]) : value; }];
          },
        };
      }
      if (name === "@privy-io/react-auth") {
        return {
          usePrivy: () => ({ ready: sdk.ready, authenticated, user: sdk.user,
            connectWallet: () => { calls.push("connect"); }, linkWallet: () => { calls.push("link"); } }),
          useModalStatus: () => ({ isOpen: sdk.modalOpen ?? false }),
          useUser: () => ({ refreshUser: async () => { calls.push("refresh"); return sdk.user; } }),
        };
      }
      if (name === "@privy-io/react-auth/solana") {
        for (const item of wallets) {
          item.signTransaction = async () => {
            calls.push({ path: "direct-bypass" });
            throw new Error("direct signing bypass");
          };
        }
        return {
          useWallets: () => ({ wallets: sdk.wallets, ready: sdk.walletsReady }),
          useCreateWallet: () => ({ createWallet: async () => {
            calls.push("create");
            if (sdk.create) await sdk.create();
            sdk.user = { ...sdk.user, linkedAccounts: [linked(signer)] };
          } }),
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
      if (name === "../wire.mts") return { describeWireResponse };
      if (name === "./contract.mts") {
        return {
          assertSignerMatches, assertWalletSupportsDevnet, assertWalletCanSignV0, classifySignResult,
          extractSignedTransaction, isUserRejection, selectSolanaWallet,
        };
      }
      if (name === "./capabilities.mts") {
        return { readStandardWalletCapabilities, assertWalletCanSignV0: assertCapabilitiesCanSignV0 };
      }
      if (name === "./diagnostics.mts") {
        return { logWalletSignDiagnostic: (code) => calls.push({ path: "diagnostic", code }) };
      }
      throw new Error(`Unexpected import: ${name}`);
    },
  });
  let cleanups = [];
  const render = () => {
    cleanups.forEach(cleanup => cleanup?.());
    effects.length = 0;
    index = 0;
    const result = compiled.exports.useDirectSolanaWallet();
    cleanups = effects.map(fn => fn());
    return result;
  };
  return { state: render(), render, calls, timers, linked };
}

test("email login waits for delayed Solana hydration, then creates one primary wallet", async () => {
  const sdk = { wallets: [], ready: false, walletsReady: false, user: { id: "fresh", email: {}, linkedAccounts: [] } };
  const h = loadAdapter({ scenario: sdk });
  assert.equal(h.state.availability, "loading");
  sdk.ready = true;
  assert.equal(h.render().availability, "loading");
  assert.deepEqual(h.calls, []);
  sdk.walletsReady = true;
  assert.equal(h.render().availability, "creating");
  h.timers.find(timer => !timer.cancelled).fn();
  h.state.retry();
  await setImmediate();
  assert.deepEqual(h.calls, ["refresh", "create"]);
  assert.equal(h.render().availability, "loading");
  sdk.wallets = [wallet({ embedded: true })];
  assert.equal(h.render().selected.address, signer);
});

test("a failed embedded wallet creation retries without a reload or duplicate calls", async () => {
  let reject = true;
  const sdk = { wallets: [], ready: true, walletsReady: true, user: { id: "retry", google: {}, linkedAccounts: [] },
    create: async () => { if (reject) throw new Error("Privy temporarily unavailable"); } };
  const h = loadAdapter({ scenario: sdk });
  h.timers[0].fn();
  await setImmediate();
  const failed = h.render();
  assert.equal(failed.availability, "unavailable");
  reject = false;
  failed.retry();
  failed.retry();
  await setImmediate();
  sdk.wallets = [wallet({ embedded: true })];
  assert.equal(h.render().selected.address, signer);
  assert.deepEqual(h.calls, ["refresh", "create", "refresh", "create"]);
});

test("returning email wallets hydrate without creation and stay selected through reorder", () => {
  const sdk = { wallets: [], ready: true, walletsReady: true, user: { id: "returning", email: {},
    linkedAccounts: [{ type: "wallet", chainType: "solana", address: signer, walletClientType: "privy" },
      { type: "wallet", chainType: "solana", address: other, walletClientType: "phantom" }] } };
  const h = loadAdapter({ scenario: sdk });
  assert.equal(h.state.availability, "loading");
  sdk.wallets = [wallet({ embedded: true })];
  assert.equal(h.render().selected.address, signer);
  sdk.wallets = [wallet({ address: other }), ...sdk.wallets];
  const both = h.render();
  assert.equal(both.selected.address, signer);
  both.select(other);
  assert.equal(h.render().selected.address, other);
  assert.deepEqual(h.calls, []);
});

test("an existing Phantom connection prevents creation and only a linked address is usable", () => {
  const sdk = { wallets: [], ready: true, walletsReady: false, user: { id: "external", email: {},
    linkedAccounts: [{ type: "wallet", chainType: "solana", address: other, walletClientType: "phantom" }] } };
  const h = loadAdapter({ scenario: sdk });
  assert.equal(h.state.availability, "loading");
  sdk.walletsReady = true;
  assert.equal(h.render().availability, "disconnected");
  h.render().connect();
  sdk.wallets = [wallet()];
  assert.equal(h.render().selected, null);
  h.render().connect();
  sdk.wallets = [wallet({ address: other })];
  assert.equal(h.render().selected.address, other);
  assert.deepEqual(h.calls, ["connect", "link"]);
});

/** Generate a real Ed25519 keypair and sign the exact compiled message bytes. */
async function signWithGeneratedKey(unsigned, keypair) {
  const { privateKey, publicKey } = keypair ?? await generateKeyPair();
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
  const keypair = await generateKeyPair();
  const payer = base58FromBytes(new Uint8Array(await crypto.subtle.exportKey("raw", keypair.publicKey)));
  const unsigned = await makeUnsignedFixture(payer, withCanonicalComputeBudget([]));
  const key = await signWithGeneratedKey(unsigned, keypair);
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address, embedded: true })],
    signTransaction: async () => ({ signedTransaction: key.signed }),
  });

  assert.equal(harness.state.selected.address, key.address);
  const outcome = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.ok(outcome.signed, "a verified broadcastable wire is returned");
  assert.deepEqual([...outcome.signed], [...key.signed]);
  assert.equal(harness.calls.filter((call) => call.path === "hook").length, 1);
  assert.equal(harness.calls.some((call) => call.path === "direct-bypass"), false);
  const call = harness.calls.find((item) => item.path === "hook");
  assert.equal(call.args.chain, "solana:devnet");
  assert.equal(call.args.wallet.marker, "raw-wallet");
  assert.deepEqual([...call.args.transaction], [...unsigned.bytes]);
  assert.equal(verifiedTradeSignature(Buffer.from(outcome.signed).toString("base64"),
    Buffer.from(unsigned.bytes).toString("base64"), payer), base58FromBytes(key.signature));
});

test("an external wallet signs through the documented hook with a full v0 wire", async () => {
  const { privateKey, publicKey } = await generateKeyPair();
  const payer = base58FromBytes(new Uint8Array(await crypto.subtle.exportKey("raw", publicKey)));
  const budget = withCanonicalComputeBudget([]);
  const unsigned = await makeFillFixture(payer, budget);
  async function signedWire(wire) {
    const signed = Uint8Array.from(wire.bytes);
    signed.set(await signBytes(privateKey, wire.bytes.subarray(65)), 1);
    return signed;
  }
  const signed = await signedWire(unsigned);
  const harness = loadAdapter({
    wallets: [wallet({ address: payer })],
    signTransaction: async () => ({ signedTransaction: signed }),
  });
  const outcome = await harness.state.sign(unsigned.bytes, payer);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.deepEqual([...outcome.signed], [...signed]);
  assert.equal(harness.calls.filter((call) => call.path === "hook").length, 1);
  assert.equal(harness.calls.some((call) => call.path === "direct-bypass"), false);
  assert.equal(harness.calls.some((call) => call.path === "diagnostic" && call.code === "verified"), true);

  const encode = (bytes) => Buffer.from(bytes).toString("base64");
  const verifyServer = (bytes) => verifiedTradeSignature(encode(bytes), encode(unsigned.bytes), payer);
  assert.equal(verifyServer(outcome.signed), base58FromBytes(signed.subarray(1, 65)));

  const changedPrice = await makeFillFixture(payer, [budget[0], { ...budget[1], data: Uint8Array.of(3, 1, 0, 0, 0, 0, 0, 0, 0) }]);
  const extraBudget = await makeFillFixture(payer, [...budget, budget[0]]);
  for (const changed of [changedPrice, extraBudget]) {
    const response = await signedWire(changed);
    const result = await classifySignResult(response, unsigned.bytes, payer);
    assert.equal(result.code, "message-mismatch");
    assert.equal(result.signed, undefined);
    assert.equal(verifyServer(response), null);
  }
  const invalid = Uint8Array.from(signed);
  invalid[1] ^= 1;
  assert.equal((await classifySignResult(invalid, unsigned.bytes, payer)).status, "invalid-signature");
  assert.equal(verifyServer(invalid), null);
  const wrong = await signWithGeneratedKey(unsigned);
  assert.equal((await classifySignResult(wrong.signed, unsigned.bytes, payer)).status, "invalid-signature");
  assert.equal(verifyServer(wrong.signed), null);
});

test("a raw 64-byte signature from a sign-only wallet is rebuilt and verified", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address })],
    signTransaction: async () => ({ signedTransaction: key.signature }),
  });
  const outcome = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(outcome.status, "verified", outcome.message);
  assert.ok(outcome.signed);
  assert.deepEqual([...outcome.signed.subarray(65)], [...unsigned.bytes.subarray(65)]);
  assert.deepEqual([...outcome.signed.subarray(1, 65)], [...key.signature]);
});

test("supported response containers are normalized without changing bytes", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const containers = [
    Buffer.from(key.signed).toString("base64"),
    base58FromBytes(key.signed),
    key.signed.buffer.slice(key.signed.byteOffset, key.signed.byteOffset + key.signed.byteLength),
    [...key.signed],
  ];
  for (const response of containers) {
    const outcome = await classifySignResult(response, unsigned.bytes, key.address);
    assert.equal(outcome.status, "verified", outcome.message);
    assert.deepEqual([...outcome.signed], [...key.signed]);
  }

  const harness = loadAdapter({
    wallets: [wallet({ address: key.address })],
    signTransaction: async () => [{ signedTransaction: key.signed }],
  });
  const arrayOutcome = await harness.state.sign(unsigned.bytes, key.address);
  assert.equal(arrayOutcome.status, "verified", arrayOutcome.message);
  assert.deepEqual([...arrayOutcome.signed], [...key.signed]);
});

test("no signing module exposes a send, simulate, confirm or broadcast path", () => {
  for (const file of ["../lib/debro-direct/wallet/privy-adapter.tsx", "../lib/debro-direct/wallet/contract.mts",
    "../lib/debro-direct/wallet/signature.mts", "../lib/debro-direct/wallet/diagnostics.mts"]) {
    const source = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(source,
      /\b(?:signAndSendTransaction|sendTransaction|confirmTransaction|simulate|broadcast)\s*\(/u,
      `${file} must sign only`);
  }
});

test("a signature from the wrong key is rejected even when the wire is structurally valid", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const harness = loadAdapter({
    wallets: [wallet({ address: key.address })],
    signTransaction: async () => ({ signedTransaction: key.signed }),
  });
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
  assert.equal(outcome.code, "message-mismatch");
  assert.equal(outcome.signed, undefined);
  const rawOutcome = await classifySignResult(key.signature, tampered, key.address);
  assert.notEqual(rawOutcome.status, "verified");
  assert.equal(rawOutcome.signed, undefined);
});

test("structural parser failures produce distinct closed codes", async () => {
  const unsigned = await makeUnsignedFixture();
  const message = unsigned.bytes.subarray(65);
  const multi = new Uint8Array(1 + 128 + message.length);
  multi[0] = 2;
  multi.set(new Uint8Array(64).fill(0x11), 1);
  multi.set(new Uint8Array(64).fill(0x22), 65);
  multi.set(message, 129);
  const count = await classifySignResult(multi, unsigned.bytes, signer);
  assert.equal(count.code, "signature-count");

  const legacy = Uint8Array.from(unsigned.bytes);
  legacy.fill(0x11, 1, 65);
  legacy[65] = 0;
  const version = await classifySignResult(legacy, unsigned.bytes, signer);
  assert.equal(version.code, "transaction-version");

  const empty = await classifySignResult(unsigned.bytes, unsigned.bytes, signer);
  assert.equal(empty.code, "invalid-signature");

  const unsupported = await classifySignResult({}, unsigned.bytes, signer);
  assert.equal(unsupported.code, "unexpected-response-shape");
  assert.equal(unsupported.signed, undefined);
});

test("malformed responses and unsupported capabilities fail before any signature is trusted", async () => {
  const unsigned = await makeUnsignedFixture();
  const malformed = loadAdapter({ signTransaction: async () => ({}) });
  const outcome = await malformed.state.sign(unsigned.bytes, signer);
  assert.equal(outcome.status, "error");
  assert.equal(outcome.code, "unexpected-response-shape");

  const cases = [
    { options: { wallets: [wallet({ hasFeature: false })] }, code: "unsupported-feature" },
    { options: { wallets: [wallet({ featureVersions: ["legacy"] })] }, code: "unsupported-version" },
    { options: { wallets: [wallet({ featureVersions: [] })] }, code: "unsupported-version" },
    { options: { wallets: [wallet({ chains: ["solana:mainnet"] })] }, code: "unsupported-network" },
  ];
  for (const item of cases) {
    const harness = loadAdapter(item.options);
    const result = await harness.state.sign(unsigned.bytes, signer);
    assert.equal(result.status, "error", item.code);
    assert.equal(result.code, item.code);
    assert.equal(result.signed, undefined);
    assert.equal(harness.calls.some((call) => call.path === "hook"), false, `${item.code} fails before signing`);
  }
});

test("user rejection is classified and nothing is returned as usable", async () => {
  const unsigned = await makeUnsignedFixture();
  const key = await signWithGeneratedKey(unsigned);
  const rejection = loadAdapter({
    wallets: [wallet({ address: key.address })],
    signTransaction: async () => { throw new Error("User rejected the request"); },
  });
  const rejected = await rejection.state.sign(unsigned.bytes, key.address);
  assert.equal(rejected.status, "rejected", rejected.message);
  assert.match(rejected.message, /rejected or cancelled/u);
  assert.equal(rejected.signed, undefined);
  assert.equal(isUserRejection(new Error("not approved")), true);
});
