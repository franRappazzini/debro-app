import assert from "node:assert/strict";
import { test } from "node:test";
import { createSolanaRpc } from "@solana/kit";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { activeWalletNetwork, walletNetworks } from "../lib/portfolio/networks.mts";
import { createQuoteMintReader } from "../lib/transactions/quote-mints.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import {
  clockAddress, decimalAmount, nativeUsdcToRawAtoms, rawAtomsToScaledUi, readMintAmountEvidence,
  readMintClock, scaledUiToRawAtoms,
} from "../lib/xstocks/mint-amounts.mts";

const now = Date.parse("2026-12-02T17:59:54.745Z");
const unix = Math.floor(now / 1000);
const slot = BigInt(476661293);
const maxU64 = "18446744073709551615";
const apple = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
const xstock = { cluster: "mainnet", ...apple } as const;
const usdc = { cluster: "mainnet", mint: walletNetworks.mainnet.usdcMint, tokenProgram: tokenPrograms[0], decimals: 6 } as const;
const clockAccount = (time = unix, clockSlot = slot) => ({
  owner: "Sysvar1111111111111111111111111111111111111", executable: false,
  data: { parsed: { type: "clock", info: { unixTimestamp: time, slot: clockSlot } } },
});
const clock = readMintClock(clockAccount(), slot, now);

function mintAccount(decimals: number, program: string, extensions?: unknown[], space = extensions?.length ? 300 : 82) {
  return { owner: program, executable: false, data: { program: program === tokenPrograms[0] ? "spl-token" : "spl-token-2022",
    space, parsed: { type: "mint", info: { isInitialized: true, decimals, extensions } } } };
}

const config = (multiplier: unknown, newMultiplier: unknown = multiplier, time: unknown = unix) => ({
  extension: "scaledUiAmountConfig",
  state: { multiplier, newMultiplier, newMultiplierEffectiveTimestamp: time },
});
const scaledMint = (multiplier: unknown, decimals = 2) => readMintAmountEvidence(
  mintAccount(decimals, tokenPrograms[1], [config(multiplier)]), { ...xstock, decimals }, clock,
);

test("forward conversion matches current truncation and preserves unscaled raw precision", () => {
  assert.equal(rawAtomsToScaledUi("101", scaledMint("0.99"), now), "0.99");
  assert.equal(rawAtomsToScaledUi("3", scaledMint("0.5"), now), "0.01");
  assert.equal(rawAtomsToScaledUi("3", scaledMint("1"), now), "0.03");
  assert.equal(rawAtomsToScaledUi("3", scaledMint("1.5"), now), "0.04");
  assert.equal(rawAtomsToScaledUi("1", scaledMint("5", 10), now), "0.0000000005");
  assert.equal(rawAtomsToScaledUi("9007199254740993", scaledMint("1", 0), now), "9007199254740992");
  assert.equal(decimalAmount(BigInt(maxU64), 8), "184467440737.09551615");
  assert.equal(rawAtomsToScaledUi(maxU64, readMintAmountEvidence(mintAccount(6, tokenPrograms[0]), usdc, clock), now), "18446744073709.551615");
  assert.throws(() => rawAtomsToScaledUi(maxU64, scaledMint(Number.MAX_VALUE), now));
  assert.throws(() => rawAtomsToScaledUi("18446744073709551616", scaledMint(1), now));
  assert.throws(() => rawAtomsToScaledUi("01", scaledMint(1), now));
});

test("inverse converts with protocol f64 truncation and rejects ambiguous raw magnitudes", () => {
  assert.equal(scaledUiToRawAtoms("0.0175", scaledMint("0.5"), now), "3");
  assert.equal(scaledUiToRawAtoms("0.0199", scaledMint("1"), now), "1");
  assert.equal(scaledUiToRawAtoms("0.045", scaledMint("1.5"), now), "3");
  assert.equal(scaledUiToRawAtoms("0.001", scaledMint("2"), now), "0");
  // This decimal is just below 29 raw atoms in the protocol's binary64 division.
  assert.equal(scaledUiToRawAtoms("0.29", scaledMint("1"), now), "28");
  for (const invalid of ["", "-1", "+1", "01", "1e2", "1.", ".5", "NaN", "Infinity", " 1", "1,5"]) {
    assert.throws(() => scaledUiToRawAtoms(invalid, scaledMint(1), now));
  }
  assert.throws(() => scaledUiToRawAtoms(maxU64, scaledMint(1, 0), now));
  assert.throws(() => scaledUiToRawAtoms("9007199254740992", scaledMint(1, 0), now));
  assert.throws(() => scaledUiToRawAtoms("1", scaledMint(2.2250738585072014e-308, 255), now));
});

test("native USDC decimal conversion is exact through u64 max and validates mint and network", () => {
  const evidence = readMintAmountEvidence(mintAccount(6, tokenPrograms[0]), usdc, clock);
  assert.equal(nativeUsdcToRawAtoms("18446744073709.551615", evidence, now), maxU64);
  assert.equal(nativeUsdcToRawAtoms("1.00000100", evidence, now), "1000001");
  assert.equal(nativeUsdcToRawAtoms("0", evidence, now), "0");
  for (const ui of ["0.0000001", "18446744073709.551616", "1e-6", "01.1"]) {
    assert.throws(() => nativeUsdcToRawAtoms(ui, evidence, now));
  }
  assert.throws(() => nativeUsdcToRawAtoms("1", { ...evidence, mint: walletNetworks.devnet.usdcMint }, now));
  assert.throws(() => nativeUsdcToRawAtoms("1", { ...evidence, cluster: "devnet" }, now));
});

test("scheduled multiplier follows Clock and old evidence expires at the scheduled boundary", () => {
  const value = mintAccount(8, tokenPrograms[1], [config("1.5", "2.5", String(unix + 1))]);
  const before = readMintAmountEvidence(value, xstock, clock);
  assert.equal(rawAtomsToScaledUi("100000000", before, now), "1.5");
  const effectiveAt = (unix + 1) * 1000;
  assert.equal(before.validUntil, effectiveAt);
  assert.equal(before.nextMultiplierAt, effectiveAt);
  const later = readMintAmountEvidence(mintAccount(8, tokenPrograms[1], [config("1.5", "2.5", String(unix + 120))]), xstock, clock);
  assert.equal(later.validUntil, clock.validUntil);
  assert.equal(later.nextMultiplierAt, (unix + 120) * 1000);
  assert.throws(() => rawAtomsToScaledUi("100000000", before, effectiveAt));
  const after = readMintAmountEvidence(value, xstock, readMintClock(clockAccount(unix + 1), slot, effectiveAt));
  assert.equal(rawAtomsToScaledUi("100000000", after, effectiveAt), "2.5");
  assert.equal(after.nextMultiplierAt, undefined);
  assert.equal(scaledUiToRawAtoms("2.5", after, effectiveAt), "100000000");
});

test("rejects stale or mismatched Clock and unreadable or unsupported extensions", () => {
  const value = scaledMint(1);
  assert.throws(() => rawAtomsToScaledUi("100", value, now - 1), /Stale/u);
  assert.throws(() => scaledUiToRawAtoms("1", value, now + 30_000), /Stale/u);
  assert.throws(() => nativeUsdcToRawAtoms("1", { ...value, ...usdc, scaled: false }, now + 30_000), /Stale/u);
  assert.throws(() => readMintClock(clockAccount(unix - 61), slot, now), /Stale/u);
  assert.throws(() => readMintClock(clockAccount(unix + 6), slot, now), /Stale/u);
  assert.throws(() => readMintClock(clockAccount(unix, slot - BigInt(1)), slot, now), /clock/u);
  assert.throws(() => readMintAmountEvidence(mintAccount(8, tokenPrograms[1], [], 300), xstock, clock), /Unverified/u);
  for (const extensions of [
    [config(1), { extension: "unparseableExtension" }], [{ extension: "interestBearingConfig", state: {} }],
    [{ extension: "transferFeeConfig", state: {} }], [config(1), config(1)],
    [config(0)], [config(-1)], [config(Infinity)], [config("NaN")], [config(1, 1, "bad")],
  ]) assert.throws(() => readMintAmountEvidence(mintAccount(8, tokenPrograms[1], extensions), xstock, clock));
});

test("quote mint reader checks Mainnet genesis, registry metadata and same-bank Clock", async () => {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const fixture = (genesis: string, stock = mintAccount(8, tokenPrograms[1], [config("1.0032690125398187", "1.0038023030588032", "1794447000")])) =>
    new Proxy(createSolanaRpc(walletNetworks.devnet.rpcUrl), {
      get(_target, method) {
        return (...args: unknown[]) => ({ send: async ({ abortSignal }: { abortSignal: AbortSignal }) => {
          assert.ok(abortSignal instanceof AbortSignal);
          calls.push({ method: String(method), args });
          if (method === "getGenesisHash") return genesis;
          if (method === "getMultipleAccounts") return {
            context: { slot }, value: [mintAccount(6, tokenPrograms[0]), stock, clockAccount()],
          };
          throw new Error("Unexpected RPC");
        } });
      },
    });
  const result = await createQuoteMintReader(fixture(walletNetworks.mainnet.genesis), () => now)(apple);
  assert.equal(result.xstock.mint, apple.mint);
  assert.equal(result.xstock.multiplier, 1.0038023030588032);
  assert.equal(result.usdc.mint, usdc.mint);
  assert.equal(result.usdc.scaled, false);
  assert.deepEqual(calls.splice(0), [
    { method: "getGenesisHash", args: [] }, { method: "getMultipleAccounts",
      args: [[usdc.mint, apple.mint, clockAddress], { commitment: "finalized", encoding: "jsonParsed" }] },
  ]);
  await assert.rejects(createQuoteMintReader(fixture(walletNetworks.devnet.genesis), () => now)(apple), /Wrong cluster/u);
  assert.deepEqual(calls.map(call => call.method), ["getGenesisHash"]);
  await assert.rejects(createQuoteMintReader(fixture(walletNetworks.mainnet.genesis, mintAccount(7, tokenPrograms[1])), () => now)(apple), /Mint mismatch/u);
  assert.equal(activeWalletNetwork.cluster, "devnet");
});

test("fractional scaling cannot increase a sell conversion beyond independently read raw atoms", () => {
  const evidence = scaledMint("1.5");
  assert.equal(rawAtomsToScaledUi("1", scaledMint("0.5"), now), "0");
  assert.equal(scaledUiToRawAtoms("0.045", evidence, now, "3"), "3");
  assert.throws(() => scaledUiToRawAtoms("0.045", evidence, now, "2"), /raw balance/u);
  assert.throws(() => scaledUiToRawAtoms("0.045", evidence, now, "02"), /invalid-amount/u);
  assert.equal(rawAtomsToScaledUi(maxU64, scaledMint("1", 0), now), "18446744073709551616");
  assert.throws(() => scaledUiToRawAtoms("18446744073709551616", scaledMint("1", 0), now, maxU64));
  const mint = readMintAmountEvidence(mintAccount(6, tokenPrograms[0]), usdc, clock);
  assert.equal(nativeUsdcToRawAtoms(rawAtomsToScaledUi(maxU64, mint, now), mint, now), maxU64);
});

test("quote mint cache coalesces requests by exact identity and never outlives multiplier activation", async () => {
  let time = now;
  let genesisReads = 0;
  let bankReads = 0;
  let fail = false;
  const scheduled = mintAccount(8, tokenPrograms[1], [config("0.99", "1.5", unix + 1)]);
  const rpc = new Proxy(createSolanaRpc(walletNetworks.mainnet.rpcUrl), {
    get(_target, name) { return () => ({ send: async () => {
      if (name === "getGenesisHash") {
        genesisReads++;
        return walletNetworks.mainnet.genesis;
      }
      assert.equal(name, "getMultipleAccounts");
      bankReads++;
      if (fail) throw new Error("unavailable");
      return { context: { slot }, value: [mintAccount(6, tokenPrograms[0]), scheduled, clockAccount(Math.floor(time / 1000))] };
    } }); },
  });
  const read = createQuoteMintReader(rpc, () => time);
  const [first, second] = await Promise.all([read(apple), read(apple)]);
  assert.equal(first, second);
  assert.equal(await read(apple), first);
  assert.equal(first.xstock.multiplier, 0.99);
  assert.deepEqual([genesisReads, bankReads], [1, 1]);

  const nvidia = verifiedAssets.find(asset => asset.assetId === "nvdax")!;
  assert.equal((await read(nvidia)).xstock.mint, nvidia.mint);
  assert.deepEqual([genesisReads, bankReads], [2, 2]);

  time = (unix + 1) * 1000;
  const refreshed = await read(apple);
  assert.equal(refreshed.xstock.multiplier, 1.5);
  assert.deepEqual([genesisReads, bankReads], [3, 3]);
  time = refreshed.xstock.validUntil;
  fail = true;
  await assert.rejects(read(apple), /unavailable/u);
  assert.deepEqual([genesisReads, bankReads], [4, 4]);
});
