import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { createElement, Fragment } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as transferPreview from "../lib/portfolio/transfer-preview.mts";
import { getBase58Decoder } from "@solana/kit";
import { abbreviated, signatureLinkModule } from "./fixtures/transaction-signature-link.mjs";

const source = ts.transpileModule(readFileSync(new URL("../app/broker/transfer-dialog.tsx", import.meta.url), "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
}).outputText;
const wallet = "SysvarC1ock11111111111111111111111111111111";
const destination = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const mint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
// A structurally plausible signed packet: one 64-byte signature then a message.
const signedPacket = Uint8Array.of(1, ...new Uint8Array(64).fill(5), ...new Uint8Array(80).fill(1));
const signedSignature = getBase58Decoder().decode(new Uint8Array(64).fill(5));

function find(node, predicate) {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, predicate);
      if (found) return found;
    }
    return null;
  }
  if (predicate(node)) return node;
  return find(node.props?.children, predicate);
}
function renderTree(node, key) {
  if (node == null || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((child, index) => renderTree(child, index));
  if (typeof node.type === "function") return renderTree(node.type(node.props), key);
  const { children, ...props } = node.props;
  if (node.type === "fragment") return createElement(Fragment, { key }, renderTree(children));
  if (node.type === "Button") return createElement("button", { key, disabled: props.disabled || props.loading }, renderTree(children));
  if (node.type === "Input") return createElement("input", { key, id: props.id, "aria-label": props.label, defaultValue: props.value });
  if (node.type === "StateMessage") return props.title;
  if (typeof node.type !== "string" || !/^[a-z]/u.test(node.type)) return null;
  return createElement(node.type, { ...props, key }, renderTree(children));
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function memoryStorage() {
  const values = new Map();
  return { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: key => values.delete(key), values };
}

function harness({ recheck = async () => "ok", getAction = async () => ({ status: "pending" }),
  listActions = async () => ({ data: [] }), storage = memoryStorage(), connected = true, walletId = "privy-wallet-id",
  assets = transferPreview.withdrawAssets({ solLamports: "1500000000", usdcAvailableAtoms: "2500000", now: 0, positions: [] }),
  responses = [], signTransaction = async () => ({ signedTransaction: signedPacket }),
  settle = () => {}, exits = [], transfer = undefined } = {}) {
  const hooks = [];
  const effectIndices = new Set();
  let index = 0, pending = [];
  const transferCalls = [];
  let resolveTransfer, rejectTransfer;
  const transferFn = transfer ?? ((id, params) => {
    transferCalls.push({ walletId: id, params });
    return new Promise((resolve, reject) => { resolveTransfer = resolve; rejectTransfer = reject; });
  });
  const signCalls = [];
  let idCounter = 0;
  const depsEqual = (a, b) => !!a && !!b && a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
  const dialogNode = { open: false, showModal() { this.open = true; }, close() { this.open = false; }, focus() {} };
  const react = {
    useId: () => "field",
    useRef: value => { const i = index++; if (!(i in hooks)) hooks[i] = { current: value === null ? dialogNode : value }; return hooks[i]; },
    useState: initial => { const i = index++; if (!(i in hooks)) hooks[i] = typeof initial === "function" ? initial() : initial;
      return [hooks[i], next => { hooks[i] = typeof next === "function" ? next(hooks[i]) : next; }]; },
    useCallback: callback => { index++; return callback; },
    useEffectEvent: callback => { index++; return callback; },
    useEffect: (callback, deps) => { const i = index++; const changed = !hooks[i] || !depsEqual(hooks[i].deps, deps);
      if (changed) hooks[i] = { deps, callback, cleanup: undefined };
      effectIndices.add(i); pending.push({ i, changed }); },
  };
  const fetches = [];
  const compiled = { exports: {} };
  vm.runInNewContext(source, {
    exports: compiled.exports, module: compiled, console: { warn: () => {} },
    document: { activeElement: null, getElementById: () => null },
    crypto: { randomUUID: () => `123e4567-e89b-42d3-a456-42661417400${idCounter++}` },
    sessionStorage: storage, window: { setTimeout: () => 0, clearTimeout: () => {} }, HTMLElement: class HTMLElement {},
    AbortSignal, btoa, atob,
    fetch: async (url, init) => {
      const body = JSON.parse(init.body);
      fetches.push({ url, body });
      const handler = responses.find(item => item.action === body.action);
      if (!handler) return { ok: false, status: 404, json: async () => ({ error: "unavailable" }) };
      const value = await handler.handle(body);
      return { ok: value.ok !== false, status: value.ok === false ? 422 : 200, json: async () => value.body };
    },
    require: id => {
      if (id === "react") return react;
      if (id === "@solana/kit") return { getBase58Decoder };
      if (id === "react/jsx-runtime") return { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }), Fragment: "fragment" };
      if (id === "@privy-io/react-auth") return { useModalStatus: () => ({ isOpen: false }),
        useTransfer: () => ({ transfer: transferFn }), useWalletActions: () => ({ getAction, listActions }) };
      if (id === "@privy-io/react-auth/solana") return { useSignTransaction: () => ({ signTransaction: async input => { signCalls.push(input); return signTransaction(input); } }) };
      if (id.includes("transfer-preview")) return transferPreview;
      if (id === "./transaction-signature-link") return signatureLinkModule;
      if (id.includes("privy-signing")) return { isPrivySigningCancellation: error => error?.cancelled === true };
      if (id.includes("i18n")) return { getI18n: () => ({ t: key => key }) };
      if (id.includes("components/ui")) return {
        Button: props => ({ type: "Button", props }), IconButton: props => ({ type: "IconButton", props }),
        Input: props => ({ type: "Input", props }), StateMessage: props => ({ type: "StateMessage", props }),
        Icon: props => ({ type: "Icon", props }),
      };
      throw Error(id);
    },
  });
  const connectedWallet = connected ? { address: wallet, standardWallet: {} } : null;
  let tree;
  function flush() {
    index = 0;
    tree = compiled.exports.default({ address: wallet, walletId, connectedWallet, reconnect: () => {},
      assets, recheck, onSettled: settle, onExit: outcome => { exits.push(outcome); } });
    const run = pending; pending = [];
    for (const { i, changed } of run) {
      if (!changed) continue;
      const hook = hooks[i];
      if (hook.cleanup) hook.cleanup();
      hook.cleanup = hook.callback();
    }
    return tree;
  }
  function unmount() {
    for (const i of effectIndices) { const hook = hooks[i]; if (hook?.cleanup) hook.cleanup(); if (hook) hook.cleanup = undefined; }
  }
  flush();
  const button = label => find(tree, node => node.props?.children === label && typeof node.props?.onClick === "function");
  const input = label => find(tree, node => node.props?.label === label && typeof node.props?.onChange === "function");
  const setInput = (label, value) => { input(label).props.onChange({ target: { value } }); flush(); };
  return {
    flush, unmount, transferCalls, signCalls, fetches, exits, storage, button, input, setInput, dialogNode,
    openAssets: () => {
      find(tree, node => node.props?.className?.includes("transfer-dialog__asset-trigger")).props.onClick();
      flush();
    },
    pickAsset: name => {
      const row = find(tree, node => node.props?.className === "transfer-dialog__asset-option" &&
        find(node, child => child.props?.children === name));
      row.props.onClick();
      flush();
    },
    html: () => renderToStaticMarkup(renderTree(tree)),
    settle: async () => { await tick(); flush(); },
    prepare: (amount = "1", to = destination) => { setInput("wallet.withdrawAmount", amount); setInput("wallet.withdrawDestination", to); },
    submit: () => { button("wallet.withdrawSubmit").props.onClick(); },
    checkAgain: () => { button("wallet.withdrawCheckAgain").props.onClick(); },
    close: () => {
      const closeButton = button("wallet.withdrawClose");
      if (closeButton) { closeButton.props.onClick(); return; }
      find(tree, node => node.props?.label === "designSystem.close").props.onClick();
    },
    resolveTransfer: value => resolveTransfer(value),
    rejectTransfer: error => rejectTransfer(error),
    text: () => JSON.stringify(tree),
    get tree() { return tree; },
  };
}

test("native SOL has no Max shortcut and warns about fee headroom", () => {
  const h = harness();
  h.openAssets();
  h.pickAsset("SOL");
  assert.equal(find(h.input("wallet.withdrawAmount").props.trailing,
    node => node.props?.className === "transfer-dialog__max"), null);
  assert.match(h.text(), /wallet\.withdrawSolFeeNote/u);
});

test("one selected control opens a searchable list with every eligible asset", () => {
  const [base] = transferPreview.withdrawAssets({ usdcAvailableAtoms: "2500000", now: 0 });
  const assets = [base, ...Array.from({ length: 53 }, (_, i) => ({
    ...base, key: `fixture-${i}`, symbol: `TKN${i}`, name: `Synthetic company ${i}`,
  }))];
  assert.match(harness({ assets: [] }).html(), /wallet\.withdrawAssetUnavailable/u);
  assert.equal((harness({ assets: [base] }).html().match(/transfer-dialog__asset-trigger/gu) ?? []).length, 1);
  const h = harness({ assets });
  assert.equal((h.html().match(/transfer-dialog__asset-trigger/gu) ?? []).length, 1);
  assert.doesNotMatch(h.html(), /transfer-dialog__asset-option/u);
  h.openAssets();
  assert.equal((h.html().match(/transfer-dialog__asset-option/gu) ?? []).length, 54);
  assert.equal((h.html().match(/<dialog\b/gu) ?? []).length, 1);
  assert.match(h.html(), /aria-pressed="true"[^>]*><span[^>]*><strong>USDC/u);
  assert.doesNotMatch(h.html(), /wallet\.withdrawSubmit/u);
  h.setInput("wallet.withdrawAssetSearch", "  COMPANY 52  ");
  assert.equal((h.html().match(/transfer-dialog__asset-option/gu) ?? []).length, 1);
  assert.match(h.html(), /TKN52/u);
  h.setInput("wallet.withdrawAssetSearch", "missing");
  assert.match(h.html(), /role="status">broker\.search\.none/u);
  assert.doesNotMatch(h.html(), /transfer-dialog__asset-option/u);
  h.tree.props.onCancel({ preventDefault() {} });
  h.flush();
  assert.match(h.html(), /transfer-dialog__asset-trigger/u);
  assert.equal(h.exits.length, 0);
});

test("same-symbol options keep their exact key and reset only the amount on change", async () => {
  const [first] = transferPreview.withdrawAssets({ usdcAvailableAtoms: "2500000", now: 0 });
  const selected = { ...first, key: mint, mint, source: { asset_address: mint }, name: "Second USD token",
    availableUi: "1.234567", availableAtoms: "1234567" };
  const checks = [];
  const h = harness({ assets: [first, selected], recheck: async input => { checks.push(input); return "ok"; } });
  h.prepare();
  h.openAssets();
  h.pickAsset("Second USD token");
  assert.equal(h.input("wallet.withdrawAmount").props.value, "");
  assert.equal(h.input("wallet.withdrawDestination").props.value, destination);
  assert.deepEqual(checks, []);
  assert.equal(h.transferCalls.length + h.signCalls.length + h.fetches.length, 0);
  find(h.input("wallet.withdrawAmount").props.trailing, node => node.props?.className === "transfer-dialog__max").props.onClick();
  h.flush();
  assert.equal(h.input("wallet.withdrawAmount").props.value, "1.234567");
  h.openAssets();
  h.pickAsset("Second USD token");
  assert.equal(h.input("wallet.withdrawAmount").props.value, "1.234567");
  h.submit();
  await h.settle();
  assert.equal(checks[0].key, mint);
  assert.equal(checks[0].atoms, "1234567");
  assert.equal(h.transferCalls[0].params.source.asset_address, mint);
  h.resolveTransfer({ status: "succeeded" });
  await h.settle();
});

test("one click submits exact provider parameters and duplicate clicks are latched", async () => {
  const h = harness();
  h.prepare("1.5");
  h.submit();
  h.submit();
  await h.settle();
  assert.equal(h.transferCalls.length, 1);
  assert.equal(h.transferCalls[0].walletId, "privy-wallet-id");
  assert.deepEqual(JSON.parse(JSON.stringify(h.transferCalls[0].params)), {
    amount: "1.5", source: { asset: "usdc", chain: "solana" }, destination: { address: destination },
    nonce: "123e4567-e89b-42d3-a456-426614174000", reference_id: "debro-withdraw-123e4567-e89b-42d3-a456-426614174000",
  });
  h.resolveTransfer({ id: "action-fixture-1", status: "pending" });
  await h.settle();
  assert.match(h.text(), /wallet\.withdrawPending/u);
  // The internal action id is never normal user-facing copy.
  assert.doesNotMatch(h.text(), /action-fixture-1/u);
  h.close();
  // A pending action may settle after close, so exit requests one refresh.
  assert.deepEqual(JSON.parse(JSON.stringify(h.exits)), [{ refreshPortfolio: true }]);
});

test("a pending embedded action becomes success automatically from the provider status", async () => {
  const storage = memoryStorage();
  let settles = 0;
  const h = harness({ storage, getAction: async () => ({ status: "succeeded" }), settle: () => { settles++; } });
  h.prepare();
  h.submit();
  await h.settle();
  h.resolveTransfer({ id: "action-1", status: "pending" });
  await h.settle();
  assert.equal(storage.values.size, 1);
  h.checkAgain();
  await h.settle(); await h.settle();
  assert.match(h.text(), /wallet\.withdrawSucceeded/u);
  assert.equal(storage.values.size, 0);
  assert.equal(settles, 1);
  h.close();
  assert.deepEqual(JSON.parse(JSON.stringify(h.exits)), [{ refreshPortfolio: false }]);
});

test("a pending embedded action becomes a distinct failure from the provider status", async () => {
  const storage = memoryStorage();
  let settles = 0;
  const h = harness({ storage, getAction: async () => ({ status: "failed" }), settle: () => { settles++; } });
  h.prepare();
  h.submit();
  await h.settle();
  h.resolveTransfer({ id: "action-2", status: "pending" });
  await h.settle();
  h.checkAgain();
  await h.settle(); await h.settle();
  assert.match(h.text(), /wallet\.withdrawActionFailed/u);
  assert.equal(storage.values.size, 0);
  assert.equal(settles, 0);
});

test("invalid amount or destination never opens the provider request", () => {
  const h = harness();
  h.prepare("2.5000001", destination);
  assert.equal(h.button("wallet.withdrawSubmit").props.disabled, true);
  h.prepare("1", wallet);
  assert.equal(h.button("wallet.withdrawSubmit").props.disabled, true);
  assert.match(h.text(), /wallet\.withdrawDestinationSelf/u);
  assert.equal(h.transferCalls.length, 0);
});

test("a cancellation is reported and clears the attempt", async () => {
  const h = harness();
  h.prepare();
  h.submit();
  await h.settle();
  h.rejectTransfer({ cancelled: true });
  await h.settle();
  assert.match(h.text(), /wallet\.withdrawCancelled/u);
  assert.equal(h.transferCalls.length, 1);
  assert.equal(h.storage.values.size, 0);
});

test("an ambiguous provider failure keeps one identity and offers only status reconciliation", async () => {
  const storage = memoryStorage();
  const h = harness({ storage, listActions: async () => ({ data: [] }) });
  h.prepare();
  h.submit();
  await h.settle();
  h.rejectTransfer(new Error("network"));
  await h.settle();
  assert.equal(storage.values.size, 1);
  const stored = JSON.parse([...storage.values.values()][0]);
  assert.equal(stored.nonce, h.transferCalls[0].params.nonce);
  assert.equal(h.button("wallet.withdrawSubmit"), null);
  assert.ok(h.button("wallet.withdrawCheckAgain"));
  h.checkAgain();
  await h.settle(); await h.settle();
  assert.equal(h.transferCalls.length, 1);
  assert.equal(storage.values.size, 1);
});

test("a stored pending action is adopted from the provider list on reopen", async () => {
  const storage = memoryStorage();
  storage.setItem(transferPreview.transferAttemptKey(wallet), JSON.stringify({
    mode: "privy", key: "usdc", symbol: "USDC", atoms: "1000000", amount: "1", decimals: 6, source: { asset: "usdc" },
    destination, nonce: "123e4567-e89b-42d3-a456-426614174000", referenceId: "debro-withdraw-123e4567-e89b-42d3-a456-426614174000",
  }));
  const h = harness({ storage, listActions: async () => ({ data: [{ id: "action-9", status: "pending",
    reference_id: "debro-withdraw-123e4567-e89b-42d3-a456-426614174000" }] }) });
  await h.settle();
  assert.match(h.text(), /wallet\.withdrawPending/u);
  assert.doesNotMatch(h.text(), /action-9/u);
  assert.equal(h.button("wallet.withdrawSubmit"), null);
  assert.equal(JSON.parse([...storage.values.values()][0]).actionId, "action-9");
});

test("a terminal stored action is cleared on reopen", async () => {
  const storage = memoryStorage();
  storage.setItem(transferPreview.transferAttemptKey(wallet), JSON.stringify({
    mode: "privy", key: "usdc", symbol: "USDC", atoms: "1000000", amount: "1", decimals: 6, source: { asset: "usdc" },
    destination, nonce: "123e4567-e89b-42d3-a456-426614174000", referenceId: "debro-withdraw-123e4567-e89b-42d3-a456-426614174000",
    actionId: "action-10", status: "pending",
  }));
  const h = harness({ storage, getAction: async () => ({ status: "succeeded" }) });
  await h.settle();
  assert.equal(storage.values.size, 0);
  assert.match(h.text(), /wallet\.withdrawSucceeded/u);
});

test("a failing provider list keeps the identity and offers no discard", async () => {
  const storage = memoryStorage();
  storage.setItem(transferPreview.transferAttemptKey(wallet), JSON.stringify({
    mode: "privy", key: "usdc", symbol: "USDC", atoms: "1000000", amount: "1", decimals: 6, source: { asset: "usdc" },
    destination, nonce: "123e4567-e89b-42d3-a456-426614174000", referenceId: "debro-withdraw-123e4567-e89b-42d3-a456-426614174000",
  }));
  const h = harness({ storage, listActions: async () => { throw new Error("synthetic"); } });
  await h.settle();
  assert.ok(h.button("wallet.withdrawCheckAgain"));
  assert.equal(storage.values.size, 1);
});

test("an unreadable action list after a Privy cancellation keeps the identity", async () => {
  const h = harness({ listActions: async () => { throw new Error("synthetic"); } });
  h.prepare();
  h.submit();
  await h.settle();
  h.rejectTransfer({ cancelled: true });
  await h.settle(); await h.settle();
  assert.equal(h.storage.values.size, 1);
  assert.equal(h.button("wallet.withdrawSubmit"), null);
  assert.ok(h.button("wallet.withdrawCheckAgain"));
});

test("a malformed provider response keeps the identity for reconciliation instead of retrying", async () => {
  const h = harness();
  h.prepare();
  h.submit();
  await h.settle();
  h.resolveTransfer({});
  await h.settle();
  assert.equal(h.storage.values.size, 1);
  assert.equal(h.button("wallet.withdrawSubmit"), null);
  h.close();
  assert.deepEqual(JSON.parse(JSON.stringify(h.exits)), [{ refreshPortfolio: true }]);
});

test("a failed pre-invocation recheck blocks the transfer and keeps no attempt", async () => {
  for (const [code, message] of [["session", "wallet.withdrawSessionChanged"], ["wallet", "wallet.withdrawAssociationInvalid"],
    ["balance", "wallet.withdrawAmountInvalid"], ["busy", "wallet.withdrawPendingOrder"],
    ["unavailable", "wallet.withdrawProviderUnavailable"]]) {
    const h = harness({ recheck: async () => code });
    h.prepare();
    h.submit();
    await h.settle();
    assert.equal(h.transferCalls.length, 0, code);
    assert.match(h.text(), new RegExp(message.replaceAll(".", "\\."), "u"), code);
    assert.equal(h.storage.values.size, 0, code);
  }
});

test("unmounting during the pre-invocation recheck cannot launch the transfer", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const h = harness({ recheck: () => gate });
  h.prepare();
  h.submit();
  await h.settle();
  h.unmount();
  release("ok");
  await tick(); await tick();
  assert.equal(h.transferCalls.length, 0);
});

test("a standard-wallet transfer prepares, signs the exact packet and confirms its signature", async () => {
  const position = {
    asset: { id: "aaplx", issuerId: "aaplx", ticker: "AAPLx", name: "Apple xStock", underlying: "", exchange: null,
      type: "stock", logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "",
      mint, decimals: 8, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", verification: "verified", halted: false },
    rawAmount: "100000000", decimals: 8, baseAmount: "1", uiAmount: "1", multiplier: 1, scaled: false, accounts: 1,
  };
  const assets = transferPreview.withdrawAssets({ now: 0, solLamports: "1500000000", positions: [position] });
  const unsigned = btoa(String.fromCharCode(...new Uint8Array(200).fill(1)));
  const h = harness({ walletId: null, assets,
    responses: [
      { action: "prepare", handle: async () => ({ body: { transfer: { transaction: unsigned, messageCommitment: "a".repeat(64),
        blockhash: "11111111111111111111111111111111", lastValidBlockHeight: "123", firstSlot: "100", feeLamports: "5000",
        rentLamports: "2039280", createDestinationAta: true } } }) },
      { action: "submit", handle: async () => ({ body: { signature: signedSignature, submitted: true } }) },
      { action: "status", handle: async () => ({ body: { status: "succeeded", signature: signedSignature, slot: "101", finalized: true } }) },
    ] });
  h.prepare("0.5");
  h.submit();
  await h.settle(); await h.settle(); await h.settle();
  assert.equal(h.fetches[0].body.action, "prepare");
  assert.equal(h.signCalls.length, 1);
  assert.equal(h.signCalls[0].chain, "solana:mainnet");
  assert.equal(h.signCalls[0].wallet.address, wallet);
  assert.equal(h.fetches[1].body.action, "submit");
  assert.equal(h.dialogNode.open, true);
  h.checkAgain();
  await h.settle(); await h.settle();
  assert.match(h.text(), /wallet\.withdrawSucceeded/u);
  const link = find(h.tree, node => node.type === signatureLinkModule.default);
  const receipt = link.type(link.props);
  assert.equal(receipt.props.href, `https://explorer.solana.com/tx/${signedSignature}`);
  assert.equal(receipt.props.children[0].props.children, abbreviated(signedSignature));
});

test("a lost submit response keeps the locally derived signature for status reconciliation", async () => {
  const position = {
    asset: { id: "aaplx", issuerId: "aaplx", ticker: "AAPLx", name: "Apple xStock", underlying: "", exchange: null,
      type: "stock", logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "",
      mint, decimals: 8, tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", verification: "verified", halted: false },
    rawAmount: "100000000", decimals: 8, baseAmount: "1", uiAmount: "1", multiplier: 1, scaled: false, accounts: 1,
  };
  const assets = transferPreview.withdrawAssets({ now: 0, solLamports: "1500000000", positions: [position] });
  const unsigned = btoa(String.fromCharCode(...new Uint8Array(200).fill(1)));
  const storage = memoryStorage();
  const h = harness({ walletId: null, assets, storage, responses: [
    { action: "prepare", handle: async () => ({ body: { transfer: { transaction: unsigned, messageCommitment: "a".repeat(64),
      blockhash: "GfVcyD5fWFJ6hRm8bsy7CoVPsLSoJhtJKRJYk8T2VVFN", lastValidBlockHeight: "123", firstSlot: "100", feeLamports: "5000",
      rentLamports: "2039280", createDestinationAta: true } } }) },
    { action: "submit", handle: async () => ({ ok: false, body: { error: "unavailable" } }) },
    { action: "status", handle: async () => ({ body: { status: "succeeded", signature: signedSignature, slot: "101", finalized: true } }) },
  ] });
  h.prepare("0.5");
  h.submit();
  await h.settle(); await h.settle(); await h.settle();
  assert.match(h.text(), /wallet\.withdrawUnresolved/u);
  assert.equal(JSON.parse([...storage.values.values()][0]).signature, signedSignature);
  h.checkAgain();
  await h.settle(); await h.settle();
  assert.match(h.text(), /wallet\.withdrawSucceeded/u);
});

test("a standard-wallet launch without a connected wallet offers reconnect only", () => {
  const h = harness({ walletId: null, connected: false });
  assert.match(h.text(), /wallet\.withdrawReconnectTitle/u);
  assert.ok(h.button("wallet.withdrawReconnect"));
  assert.equal(h.button("wallet.withdrawSubmit"), null);
});
