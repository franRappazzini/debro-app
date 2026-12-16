import test from "node:test";
import assert from "node:assert/strict";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import type { Position } from "../lib/portfolio/holdings.mts";
import { abbreviateAddress, amountWithin, destinationState, exactAmount, parseAmount, parseTransferAttempt,
  transferIdentifiers, transferPollDelay, transactionExplorerUrl, uiAmountToAtoms, validUiAmountText,
  withdrawActionStatus, withdrawAssets, withdrawAssociationValid, withdrawSource } from "../lib/portfolio/transfer-preview.mts";

const wallet = "SysvarC1ock11111111111111111111111111111111";
const mint = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const position = (overrides: Partial<Position> = {}): Position => ({
  asset: { id: "aaplx", issuerId: "aaplx", ticker: "AAPLx", name: "Apple xStock", underlying: "", exchange: null,
    type: "stock", logo: null, priceUsd: null, change: null, tokenIsin: "", underlyingIsin: null, description: "",
    mint, decimals: 8, tokenProgram: tokenPrograms[0], verification: "verified", halted: false },
  rawAmount: "100000000", decimals: 8, baseAmount: "1", uiAmount: "1", multiplier: 1, scaled: false, accounts: 1,
  ...overrides,
});

test("transferable assets include verified legacy, Token-2022 and scaled positions", () => {
  const assets = withdrawAssets({ solLamports: "1500000000", usdcAvailableAtoms: "2500000", now: 1_000, positions: [
    position(),
    position({ asset: { ...position().asset, id: "tslax", ticker: "TSLAx", mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" } }),
    position({ asset: { ...position().asset, id: "scaledx", ticker: "SCALEDx", mint: "So11111111111111111111111111111111111111112" }, scaled: true }),
    position({ asset: { ...position().asset, id: "hookedx", ticker: "HOOKEDx", mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", tokenProgram: tokenPrograms[1] } }),
    position({ rawAmount: "0", asset: { ...position().asset, id: "emptyx", ticker: "EMPTYx", mint: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM" } }),
    position({ quantityValidUntil: 1_000, asset: { ...position().asset, id: "stalex", ticker: "STALEx", mint: "11111111111111111111111111111111" } }),
  ] });
  assert.deepEqual(assets.map(asset => asset.symbol), ["USDC", "SOL", "AAPLx", "HOOKEDx", "SCALEDx", "TSLAx"]);
  assert.deepEqual(assets.map(asset => asset.decimals), [6, 9, 8, 8, 8, 8]);
  assert.deepEqual(assets.map(asset => asset.availableAtoms), ["2500000", "1500000000", "100000000", "100000000", "100000000", "100000000"]);
  assert.deepEqual(assets.map(asset => asset.kind), ["spl", "native", "spl", "token-2022", "spl", "spl"]);
  assert.equal(assets.find(asset => asset.symbol === "SCALEDx")?.scaled, true);
});

test("assets without verified identity, program or evidence are never offered", () => {
  for (const patch of [
    { tokenProgram: null }, { mint: null }, { mint: "bad" },
  ]) {
    const assets = withdrawAssets({ now: 1_000, positions: [position({ asset: { ...position().asset, ...patch } })] });
    assert.deepEqual(assets, [], JSON.stringify(patch));
  }
  for (const patch of [
    { decimals: -1 }, { decimals: 19 }, { multiplier: 0 }, { multiplier: Number.NaN }, { multiplierChangeAt: 999 },
    { uiAmount: "not-a-number" }, { uiAmount: "1.000000001" },
  ]) {
    const assets = withdrawAssets({ now: 1_000, positions: [position(patch)] });
    assert.deepEqual(assets, [], JSON.stringify(patch));
  }
  const future = withdrawAssets({ now: 1_000, positions: [position({ quantityValidUntil: 1_001 })] });
  assert.equal(future.length, 1);
});

test("duplicate mint positions are listed once and zero balances are omitted", () => {
  assert.equal(withdrawAssets({ now: 0, positions: [position(), position()] }).length, 1);
  assert.deepEqual(withdrawAssets({ now: 0, solLamports: "0", usdcAvailableAtoms: "0" }), []);
  assert.deepEqual(withdrawAssets({ now: 0, solLamports: "bad", usdcAvailableAtoms: "18446744073709551616" }), []);
});

test("amount parsing is exact, bounded and never rounds", () => {
  assert.equal(parseAmount("1.5", 6), "1500000");
  assert.equal(parseAmount(" 0.000001 ", 6), "1");
  assert.equal(parseAmount("10", 9), "10000000000");
  assert.equal(parseAmount("1.5000000", 6), "1500000");
  for (const [value, decimals] of [["1.0000001", 6], ["0", 6], ["0.0", 6], ["-1", 6], ["1e3", 6], ["1,5", 6], ["", 6],
    [".5", 6], ["1.", 6], ["18446744073709551616", 0], ["1", 19], ["1", -1]] as const) {
    assert.equal(parseAmount(value, decimals), null, `${value}/${decimals}`);
  }
  assert.equal(parseAmount("18446744073709551615", 0), "18446744073709551615");
});

test("exact amount text and available-balance comparison", () => {
  assert.equal(exactAmount("1500000", 6), "1.5");
  assert.equal(exactAmount("1", 9), "0.000000001");
  assert.equal(exactAmount("0", 6), "0");
  assert.equal(amountWithin("10", "10"), true);
  assert.equal(amountWithin("11", "10"), false);
  assert.equal(amountWithin(null, "10"), false);
  assert.equal(amountWithin("10", "bad"), false);
});

test("UI amounts convert exactly for plain and scaled mints and stay within the balance", () => {
  const plain = { decimals: 6, multiplier: 1, scaled: false, availableAtoms: "2500000" };
  assert.equal(uiAmountToAtoms("1.5", plain), "1500000");
  assert.equal(uiAmountToAtoms("2.5", plain), "2500000");
  assert.equal(uiAmountToAtoms("2.500001", plain), null);
  const scaled = { decimals: 8, multiplier: 1.0032690125398187, scaled: true, availableAtoms: "100000000" };
  const raw = uiAmountToAtoms("0.5", scaled);
  assert.ok(raw !== null && BigInt(raw) <= BigInt(scaled.availableAtoms));
  assert.equal(uiAmountToAtoms("1.000000001", scaled), null);
  assert.equal(uiAmountToAtoms("0", plain), null);
  assert.equal(validUiAmountText("1.5", 6), true);
  assert.equal(validUiAmountText("0", 6), false);
  assert.equal(validUiAmountText("1.0000001", 6), false);
  // Trailing fraction zeros are not significant, matching uiAmountToAtoms.
  assert.equal(validUiAmountText("1.000000000", 8), true);
  assert.equal(uiAmountToAtoms("1.000000000", { decimals: 8, multiplier: 2, scaled: true, availableAtoms: "100000000" }), "50000000");
});

test("destination must be a valid Solana address distinct from the source", () => {
  assert.equal(destinationState(wallet, wallet), "self");
  assert.equal(destinationState(mint, wallet), "ok");
  assert.equal(destinationState("not-an-address", wallet), "invalid");
  assert.equal(destinationState("", wallet), "invalid");
});

test("provider source is restricted to the same Solana chain", () => {
  const [usdc, sol, custom] = withdrawAssets({ now: 0, usdcAvailableAtoms: "1", solLamports: "1", positions: [position()] });
  assert.deepEqual(withdrawSource(usdc), { asset: "usdc", chain: "solana" });
  assert.deepEqual(withdrawSource(sol), { asset: "sol", chain: "solana" });
  assert.deepEqual(withdrawSource(custom), { asset_address: mint, chain: "solana" });
});

test("review identifiers are stable, unique per attempt and provider-safe", () => {
  const uuid = () => "123e4567-e89b-42d3-a456-426614174000";
  const first = transferIdentifiers(uuid);
  assert.deepEqual(first, { nonce: uuid(), referenceId: `debro-withdraw-${uuid()}` });
  assert.ok(first.nonce.length >= 24 && first.referenceId.length <= 64);
  assert.throws(() => transferIdentifiers(() => "short"));
});

test("stored transfer attempts are accepted only when internally consistent", () => {
  const valid = { mode: "privy", key: "usdc", symbol: "USDC", atoms: "1000000", amount: "1", decimals: 6, source: { asset: "usdc" },
    destination: wallet, nonce: "123e4567-e89b-42d3-a456-426614174000",
    referenceId: "debro-withdraw-123e4567-e89b-42d3-a456-426614174000" };
  assert.ok(parseTransferAttempt(JSON.stringify(valid)));
  // Legacy stored attempts had no mode field but carried a nonce.
  assert.equal(parseTransferAttempt(JSON.stringify({ ...valid, mode: undefined }))?.mode, "privy");
  for (const patch of [
    { atoms: "1000001" }, { amount: "2" }, { decimals: 9 }, { decimals: undefined }, { key: "sol" },
    { source: { asset_address: mint } }, { destination: "bad" }, { nonce: "short" }, { referenceId: "" },
    { status: "unknown" }, { actionId: 4 }, { mode: "other" },
  ]) assert.equal(parseTransferAttempt(JSON.stringify({ ...valid, ...patch })), null, JSON.stringify(patch));
  assert.equal(parseTransferAttempt("not json"), null);
  assert.equal(parseTransferAttempt(null), null);
});

test("stored standard-wallet attempts keep the reviewed packet identity", () => {
  const transaction = btoa("x".repeat(96));
  const valid = { mode: "standard", key: "usdc", symbol: "USDC", atoms: "1000000", amount: "1", decimals: 6, source: { asset: "usdc" },
    destination: wallet, transaction, messageCommitment: "a".repeat(64), blockhash: "11111111111111111111111111111111",
    lastValidBlockHeight: "123", firstSlot: "100" };
  assert.ok(parseTransferAttempt(JSON.stringify(valid)));
  assert.ok(parseTransferAttempt(JSON.stringify({ ...valid, signature: "5".repeat(88), slot: "101" })));
  const scaled = { ...valid, key: mint, source: { asset_address: mint }, scaled: true, multiplier: 2,
    decimals: 8, amount: "0.5", atoms: "25000000" };
  assert.ok(parseTransferAttempt(JSON.stringify(scaled)));
  for (const patch of [
    { transaction: "not-base64" }, { messageCommitment: "short" }, { blockhash: "bad!" },
    { lastValidBlockHeight: "-1" }, { firstSlot: "abc" }, { signature: "short" }, { slot: "x" },
    { scaled: true, multiplier: undefined }, { scaled: true, amount: "not-a-number" },
  ]) assert.equal(parseTransferAttempt(JSON.stringify({ ...valid, ...patch })), null, JSON.stringify(patch));
  // A scaled attempt survives a multiplier change and non-significant zeros:
  // its UI text is validated structurally and the server re-derives exact atoms.
  assert.ok(parseTransferAttempt(JSON.stringify({ ...scaled, multiplier: 2.5 })));
  assert.ok(parseTransferAttempt(JSON.stringify({ ...scaled, amount: "0.50000000" })));
});

test("provider action status is read explicitly", () => {
  for (const status of ["pending", "succeeded", "failed", "rejected"] as const) {
    assert.equal(withdrawActionStatus({ status }), status);
  }
  assert.equal(withdrawActionStatus({ status: "unknown" }), null);
  assert.equal(withdrawActionStatus(null), null);
});

test("foreground polling backs off and stays bounded", () => {
  assert.deepEqual([0, 1, 2, 3, 10].map(transferPollDelay), [750, 1500, 2000, 2000, 2000]);
  assert.throws(() => transferPollDelay(-1));
  assert.throws(() => transferPollDelay(1.5));
});

test("display helpers shorten only verified addresses and link only signatures", () => {
  assert.equal(abbreviateAddress(wallet), "Sysv…1111");
  assert.equal(abbreviateAddress("not-an-address"), "not-an-address");
  const signature = "5".repeat(88);
  assert.equal(transactionExplorerUrl(signature, "mainnet"), `https://explorer.solana.com/tx/${signature}`);
  assert.equal(transactionExplorerUrl(signature, "devnet"), `https://explorer.solana.com/tx/${signature}?cluster=devnet`);
  assert.equal(transactionExplorerUrl("short", "mainnet"), null);
});

test("withdraw association requires a fresh Mainnet session with the enabled capability", () => {
  const now = 100_000;
  const association = { network: "mainnet" as const, sessionScope: "scope", associationVerifiedAt: now - 1_000,
    requestedAt: now - 1_000, expiresAt: Math.floor(now / 1000) + 3600, associatedWallets: [wallet],
    mainnetFunding: true, mainnetWithdraw: true };
  assert.equal(withdrawAssociationValid(association, "scope", now), true);
  assert.equal(withdrawAssociationValid({ ...association, mainnetWithdraw: false }, "scope", now), false);
  assert.equal(withdrawAssociationValid({ ...association, sessionScope: "other" }, "scope", now), false);
  assert.equal(withdrawAssociationValid({ ...association, requestedAt: now - 120_000 }, "scope", now), false);
  assert.equal(withdrawAssociationValid(undefined, "scope", now), false);
});
