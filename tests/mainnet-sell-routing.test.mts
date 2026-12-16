import assert from "node:assert/strict";
import { test } from "node:test";
import { address, getBase58Decoder } from "@solana/kit";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import { lastMeaningfulDiagnostic } from "../lib/transactions/canary-review-diagnostics.mts";
import { jupiterNoRoute, jupiterQuoteUnavailable } from "../lib/transactions/jupiter-contract.mts";
import { inspectManagedTrace, validateManagedTrace } from "../lib/transactions/jupiter-managed-swap.mts";

const key = (byte: number) => address(getBase58Decoder().decode(new Uint8Array(32).fill(byte)));
const aaplx = verifiedAssets.find(asset => asset.assetId === "aaplx")!;
const taker = key(2);
const input = { ata: key(10), mint: address(aaplx.mint), tokenProgram: aaplx.tokenProgram, decimals: aaplx.decimals };
const output = { ata: key(11), mint: address(walletNetworks.mainnet.usdcMint),
  tokenProgram: walletNetworks.mainnet.usdcProgram, decimals: walletNetworks.mainnet.usdcDecimals };
const poolInput = key(12);
const poolOutput = key(13);
const poolAuthority = key(14);
const feeAccount = key(15);
const plan = { routeIndex: 3, setupIndex: -1, setupPayer: null };
const fee = { rateBps: 10, platformRateBps: 10, mint: output.mint, tokenProgram: output.tokenProgram,
  destination: feeAccount, instructionRateBps: 10 };
const terms = { taker, input, output, inputAtoms: "286420", minimumOutputAtoms: "983468", fee };

/**
 * Structure observed from a live Metis/Raydium CLMM AAPLx -> USDC sell
 * simulation: exact Token-2022 input debit, USDC credit to the taker ATA, then
 * the 10-bps platform fee swept from that ATA by the taker.
 */
type TraceOptions = {
  fee?: string; feeType?: "transfer" | "transferChecked"; feeAuthority?: ReturnType<typeof key>;
  feeProgram?: string; feeDestination?: ReturnType<typeof key>; feeMint?: string;
};
function observedTrace({ fee = "994", feeType = "transfer", feeAuthority = taker,
  feeProgram = output.tokenProgram, feeDestination = feeAccount, feeMint = output.mint }: TraceOptions = {}) {
  return [{ index: 3, instructions: [
    { programId: input.tokenProgram, parsed: { type: "transferChecked", info: {
      source: input.ata, destination: poolInput, authority: taker, mint: input.mint,
      tokenAmount: { amount: "286420", decimals: 8 } } } },
    { programId: output.tokenProgram, parsed: { type: "transferChecked", info: {
      source: poolOutput, destination: output.ata, authority: poolAuthority, mint: output.mint,
      tokenAmount: { amount: "994397", decimals: 6 } } } },
    { programId: feeProgram, parsed: feeType === "transfer"
      ? { type: "transfer", info: { source: output.ata, destination: feeDestination, authority: feeAuthority, amount: fee } }
      : { type: "transferChecked", info: { source: output.ata, destination: feeDestination, authority: feeAuthority,
        mint: feeMint, tokenAmount: { amount: fee, decimals: 6 } } } },
  ] }];
}

test("observed Metis sell trace admits only the declared platform fee", () => {
  assert.equal(validateManagedTrace(observedTrace(), plan, terms, BigInt(0), 0), BigInt(993403));
  assert.equal(validateManagedTrace(observedTrace({ feeType: "transferChecked" }), plan, terms, BigInt(0), 0), BigInt(993403));
});

test("fee discovery requires an observed, single destination within the route", () => {
  const unbound = { ...terms, fee: { ...fee, destination: null } };
  assert.equal(inspectManagedTrace(observedTrace(), plan, unbound, BigInt(0), 0, true).feeDestination, feeAccount);
  const missing = observedTrace();
  missing[0].instructions.pop();
  assert.throws(() => inspectManagedTrace(missing, plan, unbound, BigInt(0), 0, true), /unexpected-managed-platform-fee/u);
  const split = observedTrace();
  split[0].instructions.push(observedTrace({ fee: "1", feeDestination: key(16) })[0].instructions[2]);
  assert.throws(() => inspectManagedTrace(split, plan, unbound, BigInt(0), 0, true), /unexpected-managed-platform-fee/u);
  assert.throws(() => inspectManagedTrace(observedTrace(), { ...plan, routeIndex: 4 }, unbound, BigInt(0), 0, true),
    /unsupported-cpi-groups/u);
});

test("observed Metis sell trace rejects unauthorized or unbounded fee effects", () => {
  for (const [trace, reason] of [
    [observedTrace({ fee: "995" }), /unexpected-managed-platform-fee/u],
    [observedTrace({ feeAuthority: poolAuthority }), /unexpected-wallet-cpi/u],
    [observedTrace({ feeProgram: tokenPrograms[1] }), /unexpected-wallet-cpi/u],
    [observedTrace({ feeDestination: output.ata }), /unexpected-wallet-cpi/u],
    [observedTrace({ feeDestination: key(16) }), /unexpected-managed-platform-fee/u],
    [observedTrace({ feeType: "transferChecked", feeMint: input.mint }), /unexpected-wallet-cpi/u],
  ] as const) {
    assert.throws(() => validateManagedTrace(trace, plan, terms, BigInt(0), 0), reason);
  }
  // A sweep without persisted fee authorization keeps historical no-sweep semantics.
  assert.throws(() => validateManagedTrace(observedTrace(), plan,
    { ...terms, fee: undefined }, BigInt(0), 0), /unexpected-managed-platform-fee/u);
  // The rate comes from the authorization, not from the packet.
  assert.throws(() => validateManagedTrace(observedTrace(), plan,
    { ...terms, fee: { ...fee, platformRateBps: 9 } }, BigInt(0), 0), /unexpected-managed-platform-fee/u);
  // Net output after the fee, not the gross credit, must meet the floor.
  assert.throws(() => validateManagedTrace(observedTrace(), plan,
    { ...terms, minimumOutputAtoms: "993404" }, BigInt(0), 0), /unexpected-managed-swap-effects/u);
});

test("a final transport rejection does not mask route-specific validation", () => {
  const simulation = { code: "simulation_evidence" as const, phase: "simulation-effects", reason: "unexpected-wallet-cpi" };
  const http = { code: "jupiter_http_rejection" as const, metadata: { httpStatus: 400 } };
  assert.deepEqual(lastMeaningfulDiagnostic([{ diagnostic: simulation }, { diagnostic: http }]), simulation);
  assert.deepEqual(lastMeaningfulDiagnostic([{ diagnostic: http }]), http);
  const noRoute = { code: "jupiter_no_route" as const };
  assert.deepEqual(lastMeaningfulDiagnostic([{ diagnostic: simulation }, { diagnostic: noRoute }]), simulation);
  const unsupported = { code: "simulation_profile" as const, reason: "managed-exact-input-unestablished" as const };
  assert.deepEqual(lastMeaningfulDiagnostic([{ diagnostic: simulation }, { diagnostic: unsupported }, { diagnostic: noRoute }]), simulation);
  assert.deepEqual(lastMeaningfulDiagnostic([{ diagnostic: noRoute }]), noRoute);
  // "Failed to get quotes" is an aggregation failure, not proof of no route.
  assert.equal(jupiterNoRoute({ error: "Failed to get quotes", transaction: null }), false);
  assert.equal(jupiterQuoteUnavailable({ error: "Failed to get quotes", transaction: null }), true);
  assert.equal(jupiterNoRoute({ error: "No routes found", transaction: null }), true);
  assert.equal(jupiterQuoteUnavailable({ error: "No routes found", transaction: null }), false);
  assert.equal(jupiterNoRoute({ error: "Invalid input mint", transaction: null }), false);
});
