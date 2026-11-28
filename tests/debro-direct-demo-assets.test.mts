/** Pure demo-asset presentation rules: no RPC, React or wallet SDK. */

import assert from "node:assert/strict";
import test from "node:test";
import {
  demoAssetAmount, demoAssetsView, type DemoAssetsState,
} from "../lib/debro-direct/demo-assets.mts";
import type { DirectSnapshotDTO, DirectTokenDTO } from "../lib/debro-direct/types.mts";

const walletA = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const walletB = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";

function token(
  symbol: "dSTOCK" | "dUSDC", balance: string | null, exists = true,
): DirectTokenDTO {
  const decimals = symbol === "dSTOCK" ? 6 : 6;
  const display = balance === null ? null
    : (BigInt(balance) / BigInt(10 ** decimals)).toString() +
      (BigInt(balance) % BigInt(10 ** decimals) === BigInt(0) ? "" : `.${(BigInt(balance) % BigInt(10 ** decimals)).toString().padStart(decimals, "0").replace(/0+$/u, "")}`);
  return {
    symbol, mint: `mint-${symbol}`, associatedTokenAccount: `ata-${symbol}`,
    exists, balance, balanceDisplay: exists ? display : null,
  };
}

function snapshot(
  owner: string,
  { dstock = "2000000", dusdc = "20000000", lamports = "50000000", includeTokens = true } = {},
): DirectSnapshotDTO {
  return {
    network: "devnet", genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG", checkedAt: "now",
    market: {} as never, orders: [], walletAddress: owner, lamports,
    tokens: includeTokens ? [token("dSTOCK", dstock), token("dUSDC", dusdc)] : null,
    onboarding: null, error: null,
  };
}

const view = (input: Partial<Parameters<typeof demoAssetsView>[0]>) => demoAssetsView({
  wallet: walletA, authenticated: true, snapshot: snapshot(walletA), failed: false, refreshing: false, ...input,
});

test("a funded wallet shows its exact available dSTOCK, dUSDC and Devnet SOL", () => {
  const result = view({});
  assert.equal(result.state, "ready");
  assert.equal(result.settled, true);
  assert.deepEqual(result.balances.map((entry) => entry.id), ["dSTOCK", "dUSDC", "sol"]);
  assert.equal(demoAssetAmount(result, "dSTOCK"), "2");
  assert.equal(demoAssetAmount(result, "dUSDC"), "20");
  assert.equal(demoAssetAmount(result, "sol"), "0.05");
});

test("a wallet with no token accounts reads as empty, not as a fabricated zero", () => {
  const result = view({
    snapshot: { ...snapshot(walletA, { lamports: "0" }), tokens: [token("dSTOCK", null, false), token("dUSDC", null, false)] },
  });
  assert.equal(result.state, "empty");
  assert.equal(demoAssetAmount(result, "dSTOCK"), null);
  assert.equal(demoAssetAmount(result, "dUSDC"), null);
  assert.equal(demoAssetAmount(result, "sol"), "0");
});

test("an all-zero funded wallet is empty rather than ready", () => {
  const result = view({
    snapshot: snapshot(walletA, { dstock: "0", dusdc: "0", lamports: "0" }),
  });
  assert.equal(result.state, "empty");
});

test("a snapshot for a different wallet is never displayed", () => {
  const result = view({ snapshot: snapshot(walletB) });
  assert.equal(result.state, "loading", "the selected wallet has no verified read yet");
  assert.deepEqual(result.balances, []);
  assert.equal(result.settled, false);
});

test("a non-Devnet snapshot is never displayed", () => {
  const result = view({ snapshot: { ...snapshot(walletA), network: "mainnet" as never } });
  assert.equal(result.state, "loading");
  assert.deepEqual(result.balances, []);
});

test("no selected wallet is an explicit no-wallet state with no balances", () => {
  const result = view({ wallet: null });
  assert.equal(result.state, "no-wallet");
  assert.deepEqual(result.balances, []);
  assert.equal(demoAssetAmount(result, "sol"), null);
});

test("an unauthenticated session shows no balances even if a snapshot exists", () => {
  const result = view({ authenticated: false });
  assert.equal(result.state, "no-wallet");
  assert.deepEqual(result.balances, []);
});

test("a failed read with no usable snapshot is an error, not an empty wallet", () => {
  const result = view({ snapshot: null, failed: true });
  assert.equal(result.state, "error");
  assert.deepEqual(result.balances, []);
});

test("a failed read over a verified snapshot preserves it as stale", () => {
  const result = view({ failed: true, refreshing: true });
  assert.equal(result.state, "stale");
  assert.equal(result.settled, true, "last verified values are still shown");
  assert.equal(result.refreshing, true);
  assert.equal(demoAssetAmount(result, "dUSDC"), "20");
});

test("states are exhaustive and mutually exclusive", () => {
  const seen = new Set<DemoAssetsState>([
    view({}).state, view({ wallet: null }).state, view({ snapshot: null }).state,
    view({ snapshot: null, failed: true }).state, view({ failed: true }).state,
    view({ snapshot: { ...snapshot(walletA, { dstock: "0", dusdc: "0", lamports: "0" }) } }).state,
  ]);
  assert.deepEqual([...seen].sort(), ["empty", "error", "loading", "no-wallet", "ready", "stale"]);
});

test("large balances are formatted without precision loss", () => {
  const result = view({
    snapshot: snapshot(walletA, { dstock: "123456789012345", dusdc: "999999999999999999" }),
  });
  assert.equal(demoAssetAmount(result, "dSTOCK"), "123456789.012345");
  assert.equal(demoAssetAmount(result, "dUSDC"), "999999999999.999999");
});

test("a malformed SOL reading is not shown as a balance", () => {
  const result = view({ snapshot: { ...snapshot(walletA), lamports: "not-a-number" } });
  assert.equal(demoAssetAmount(result, "sol"), null);
});
