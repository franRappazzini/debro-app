import { createHash } from "node:crypto";
import { address, getAddressDecoder, type Base64EncodedWireTransaction, type createSolanaRpc, type Slot } from "@solana/kit";
import { rawAtomsToScaledUi, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import { object, tokenPrograms } from "../xstocks/catalog.mts";
import { balanceEffectCommitment, cpiCommitment, readFinalizedBalanceEffects } from "./jupiter-balance-effects.mts";
import { u64 } from "./amounts.mts";
import { decodeV0Transaction, type ResolvedTransaction } from "./wire.mts";

export type SimulationRpc = Pick<ReturnType<typeof createSolanaRpc>,
  "getMultipleAccounts" | "simulateTransaction" | "getMinimumBalanceForRentExemption">;
type Leg = { mint: string; tokenProgram: string; decimals: number; ata: string; makerAta: string };
export type RfqSimulation = {
  createsOutput?: boolean; planning?: boolean;
  nativeOutput?: { temporary: string | null };
  encoded: string; wire: ResolvedTransaction; taker: string; maker: string; rentPayer: string;
  input: Leg; output: Leg; inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string;
  feeLamports: bigint; rentLamports: number | null; minContextSlot: Slot;
  expiresAt: number; outputMintEvidence: MintAmountEvidence; outputAccountExtensions: readonly number[]; now: () => number; requestSignal?: AbortSignal;
};

const system = "11111111111111111111111111111111";
const ataProgram = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
const rfqProgram = "61DFfeTKM7trxYcPQCM78bJ794ddZprZpAwAnLiwTpYH";
const safe = { eligibleForExecution: false as const };
const configuration = { encoding: "base64", commitment: "confirmed", sigVerify: false,
  replaceRecentBlockhash: false, innerInstructions: true } as const;
const zero = BigInt(0);
const extensionSizes = new Map([[7, 0], [15, 1], [27, 0]]); // ImmutableOwner, TransferHookAccount, PausableAccount

export class EvidenceFailure extends Error {}
export function requireEvidence(value: unknown, reason: string): asserts value {
  if (!value) throw new EvidenceFailure(reason);
}

export function rpcInteger(value: unknown): bigint {
  requireEvidence(typeof value === "bigint" || typeof value === "number" && Number.isSafeInteger(value), "invalid-rpc-integer");
  return u64(String(value));
}

export function snapshot(value: unknown) {
  if (value === null) return null;
  const row = object(value);
  requireEvidence(row.executable === false && typeof row.owner === "string" && Array.isArray(row.data) &&
    row.data.length === 2 && row.data[1] === "base64" && typeof row.data[0] === "string" && row.data[0].length <= 512,
  "invalid-account-snapshot");
  const bytes = Buffer.from(row.data[0], "base64");
  requireEvidence(bytes.toString("base64") === row.data[0], "invalid-account-snapshot");
  return { program: row.owner, lamports: rpcInteger(row.lamports), bytes };
}

type Snapshot = ReturnType<typeof snapshot>;
export function tokenSnapshot(row: Snapshot, leg: Pick<Leg, "mint" | "tokenProgram">, owner: string, native = false) {
  requireEvidence(row?.program === leg.tokenProgram, "unexpected-token-program");
  const b = row.bytes;
  const decoder = getAddressDecoder();
  requireEvidence(b.length >= 165 && decoder.decode(b, 0) === leg.mint && decoder.decode(b, 32) === owner,
    "unexpected-token-owner-or-mint");
  requireEvidence(b[108] === 1 && b.readUInt32LE(72) === 0 && b.readUInt32LE(109) === (native ? 1 : 0) &&
    b.readBigUInt64LE(121) === zero && b.readUInt32LE(129) === 0, "unexpected-token-authority-or-state");
  if (native) requireEvidence(b.length === 165 && b.readBigUInt64LE(113) > zero &&
    row.lamports === b.readBigUInt64LE(113) + b.readBigUInt64LE(64), "unexpected-native-token-backing");
  const extensions: number[] = [];
  if (b.length !== 165) {
    requireEvidence(leg.tokenProgram === tokenPrograms[1] && b[165] === 2, "unexpected-token-layout");
    for (let i = 166; i < b.length;) {
      requireEvidence(i + 4 <= b.length, "invalid-token-extension");
      const type = b.readUInt16LE(i);
      const length = b.readUInt16LE(i + 2);
      requireEvidence(extensionSizes.get(type) === length && i + 4 + length <= b.length &&
        !extensions.includes(type) && (type !== 15 || b[i + 4] === 0), "unsupported-token-extension");
      extensions.push(type);
      i += 4 + length;
    }
  }
  return { atoms: b.readBigUInt64LE(64), extensions, bytes: b, size: b.length };
}

/** Decode account state with the same binary checks used for funded diagnostics. */
export function verifyInvestmentTokenSnapshot(data: string, leg: Pick<Leg, "mint" | "tokenProgram" | "decimals">,
  owner: string, atoms: string, extensionIds: readonly number[]) {
  const token = tokenSnapshot(snapshot({ owner: leg.tokenProgram, lamports: 0, executable: false,
    data: [data, "base64"] }), leg, owner);
  requireEvidence(token.atoms === u64(atoms) &&
    token.extensions.toSorted((a, b) => a - b).join(",") === extensionIds.toSorted((a, b) => a - b).join(","),
  "unverified-investment-token-snapshot");
  return createHash("sha256").update(token.bytes.subarray(0, 64)).update(token.bytes.subarray(72)).digest("hex");
}

export function tokenRows(rows: unknown, count: number) {
  requireEvidence(Array.isArray(rows) && rows.length <= count, "missing-native-token-balances");
  const entries = new Map<number, { mint: unknown; program: unknown; owner: unknown; atoms: bigint; decimals: bigint }>();
  for (const value of rows) {
    const row = object(value);
    const index = Number(rpcInteger(row.accountIndex));
    const quantities = object(row.uiTokenAmount);
    requireEvidence(index < count && !entries.has(index), "invalid-native-token-balances");
    entries.set(index, { mint: row.mint, program: row.programId, owner: row.owner, atoms: u64(quantities.amount),
      decimals: rpcInteger(quantities.decimals) });
  }
  return entries;
}

function cpiInfo(value: unknown, program: string, type: string) {
  const ix = object(value);
  const parsed = object(ix.parsed);
  requireEvidence(ix.programId === program && parsed.type === type && rpcInteger(ix.stackHeight) === BigInt(2),
    "unsupported-cpi-instruction");
  return object(parsed.info);
}

export function outputAccountLayout(e: { output: { tokenProgram: string }; outputAccountExtensions: readonly number[] }) {
  const extensions = e.output.tokenProgram === tokenPrograms[1] ? [7, ...e.outputAccountExtensions].toSorted((a, b) => a - b) : [];
  const size = extensions.reduce((size, id) => size + 4 + extensionSizes.get(id)!, extensions.length ? 166 : 165);
  requireEvidence(Number.isSafeInteger(size), "unexpected-ata-allocation");
  return { extensions, size };
}

function checkedCpi(groups: unknown, e: RfqSimulation, rent: bigint, size: number, credit: bigint, temporaryRent: bigint) {
  const creates = e.createsOutput !== false;
  requireEvidence(Array.isArray(groups) && groups.length === (creates ? 2 : 1), "unsupported-cpi-groups");
  const fillIndex = e.wire.instructions.findIndex(ix => ix.program === rfqProgram);
  const fill = object(groups.at(-1));
  const temp = e.nativeOutput?.temporary;
  requireEvidence(rpcInteger(fill.index) === BigInt(fillIndex) &&
    Array.isArray(fill.instructions) && fill.instructions.length === (temp ? 6 : 2), "unsupported-cpi-groups");
  const read = cpiInfo;
  const creation = [];
  if (creates) {
    const ata = object(groups[0]);
    const ataIndex = e.wire.instructions.findIndex(ix => ix.program === ataProgram);
    requireEvidence(rpcInteger(ata.index) === BigInt(ataIndex) &&
      Array.isArray(ata.instructions) && ata.instructions.length === 4, "unsupported-cpi-groups");
    const sizing = read(ata.instructions[0], e.output.tokenProgram, "getAccountDataSize");
    const create = read(ata.instructions[1], system, "createAccount");
    const immutable = read(ata.instructions[2], e.output.tokenProgram, "initializeImmutableOwner");
    const initialize = read(ata.instructions[3], e.output.tokenProgram, "initializeAccount3");
    requireEvidence(sizing.mint === e.output.mint && create.source === e.rentPayer && create.newAccount === e.output.ata &&
      create.owner === e.output.tokenProgram && rpcInteger(create.space) === BigInt(size) &&
      rpcInteger(create.lamports) === rent && immutable.account === e.output.ata && initialize.account === e.output.ata &&
      initialize.mint === e.output.mint && initialize.owner === e.taker, "unexpected-ata-creation-cpi");
    creation.push("getAccountDataSize", "system:createAccount", "initializeImmutableOwner", "initializeAccount3");
  }
  const fillInstructions = fill.instructions;
  const transfers = [
    { leg: e.input, source: e.input.ata, destination: e.input.makerAta, authority: e.taker, atoms: u64(e.inputAtoms) },
    ...(!e.nativeOutput ? [{ leg: e.output, source: e.output.makerAta, destination: e.output.ata, authority: e.maker, atoms: credit }] : []),
  ];
  const rfqFill: string[] = transfers.map(({ leg, source, destination, authority, atoms }, i) => {
    const checked = leg.tokenProgram === tokenPrograms[1];
    const ix = read(fillInstructions[i], leg.tokenProgram, checked ? "transferChecked" : "transfer");
    const amount = checked ? object(ix.tokenAmount) : { amount: ix.amount };
    requireEvidence(ix.source === source && ix.destination === destination && ix.authority === authority &&
      u64(amount.amount) === atoms && (!checked || ix.mint === leg.mint && rpcInteger(amount.decimals) === BigInt(leg.decimals)),
    "unexpected-rfq-transfer-cpi");
    return checked ? "token-2022:transferChecked" : "spl-token:transfer";
  });
  if (e.nativeOutput) {
    if (temp) {
      const create = read(fillInstructions[1], system, "createAccount");
      const initialize = read(fillInstructions[2], e.output.tokenProgram, "initializeAccount3");
      const transfer = read(fillInstructions[3], e.output.tokenProgram, "transfer");
      const close = read(fillInstructions[4], e.output.tokenProgram, "closeAccount");
      requireEvidence(create.source === e.maker && create.newAccount === temp && create.owner === e.output.tokenProgram &&
        rpcInteger(create.space) === BigInt(165) && rpcInteger(create.lamports) === temporaryRent &&
        initialize.account === temp && initialize.mint === e.output.mint && initialize.owner === e.maker &&
        transfer.source === e.output.makerAta && transfer.destination === temp && transfer.authority === e.maker &&
        u64(transfer.amount) === credit && close.account === temp && close.destination === e.maker && close.owner === e.maker,
      "unexpected-native-output-cpi");
      rfqFill.push("system:createAccount", "spl-token:initializeAccount3", "spl-token:transfer", "spl-token:closeAccount");
    }
    const transfer = read(fillInstructions.at(-1), system, "transfer");
    requireEvidence(transfer.source === e.maker && transfer.destination === e.taker && rpcInteger(transfer.lamports) === credit,
      "unexpected-native-output-cpi");
    rfqFill.push("system:transfer");
  }
  return { ata: creation, rfqFill };
}

function reportError(value: unknown) {
  if (typeof value === "string" && ["BlockhashNotFound", "AccountNotFound", "InsufficientFundsForFee"].includes(value)) return value;
  try {
    const error = object(value).InstructionError;
    if (Array.isArray(error) && error.length === 2) {
      const index = String(rpcInteger(error[0]));
      const cause = error[1];
      if (cause === "InsufficientFunds" || cause === "InvalidArgument") return { instructionIndex: index, cause };
      const custom = object(cause).Custom;
      return { instructionIndex: index, customCode: String(rpcInteger(custom)) };
    }
  } catch { /* An unrecognized shape never leaves the diagnostic. */ }
  return "runtime-error";
}

async function validateEffects(rpc: SimulationRpc, e: RfqSimulation, v: Record<string, unknown>,
  keys: readonly string[], preValues: readonly unknown[], abortSignal: AbortSignal) {
  const all = e.wire.accounts.map(account => account.address);
  requireEvidence(Array.isArray(v.accounts) && v.accounts.length === keys.length && preValues.length === keys.length,
    "missing-account-snapshots");
  const post = new Map(keys.map((key, i) => [key, snapshot((v.accounts as unknown[])[i])]));
  const pre = new Map(keys.map((key, i) => [key, snapshot(preValues[i])]));
  const legs = [
    { key: e.input.ata, leg: e.input, owner: e.taker }, { key: e.input.makerAta, leg: e.input, owner: e.maker },
    ...(!e.nativeOutput ? [{ key: e.output.ata, leg: e.output, owner: e.taker }, { key: e.output.makerAta, leg: e.output, owner: e.maker }]
      : e.nativeOutput.temporary ? [{ key: e.output.makerAta, leg: e.output, owner: e.maker }] : []),
  ];
  requireEvidence(Array.isArray(v.preBalances) && Array.isArray(v.postBalances), "missing-native-lamport-balances");
  requireEvidence(v.preBalances.length === all.length && v.postBalances.length === all.length, "invalid-native-lamport-balances");
  const lamportsBefore = v.preBalances.map(rpcInteger);
  const lamportsAfter = v.postBalances.map(rpcInteger);
  const tokenBefore = tokenRows(v.preTokenBalances, all.length);
  const tokenAfter = tokenRows(v.postTokenBalances, all.length);
  const atoms: bigint[] = [];
  const output = e.nativeOutput ? null : tokenSnapshot(post.get(e.output.ata) ?? null, e.output, e.taker);
  for (const { key, leg, owner } of legs) {
    const idx = all.indexOf(key);
    const native = !!e.nativeOutput && leg === e.output;
    const after = tokenSnapshot(post.get(key) ?? null, leg, owner, native);
    const afterNative = tokenAfter.get(idx);
    const beforeNative = tokenBefore.get(idx);
    requireEvidence(afterNative?.owner === owner && afterNative.mint === leg.mint && afterNative.program === leg.tokenProgram &&
      afterNative.decimals === BigInt(leg.decimals) && afterNative.atoms === after.atoms, "token-post-snapshot-mismatch");
    if (key === e.output.ata && e.createsOutput !== false) {
      requireEvidence(!pre.get(key) && !beforeNative && lamportsBefore[idx] === zero, "unexpected-existing-output-ata");
      atoms.push(after.atoms);
    } else {
      const before = tokenSnapshot(pre.get(key) ?? null, leg, owner, native);
      requireEvidence(beforeNative?.owner === owner && beforeNative.mint === leg.mint && beforeNative.program === leg.tokenProgram &&
        beforeNative.decimals === BigInt(leg.decimals) && beforeNative.atoms === before.atoms, "token-pre-snapshot-mismatch");
      requireEvidence(before.bytes.subarray(0, 64).equals(after.bytes.subarray(0, 64)) &&
        before.bytes.subarray(72).equals(after.bytes.subarray(72)), "unexpected-token-state-change");
      atoms.push(after.atoms - before.atoms);
    }
    tokenBefore.delete(idx);
    tokenAfter.delete(idx);
  }
  requireEvidence(tokenBefore.size === 0 && tokenAfter.size === 0, "unexpected-token-balance-accounts");
  const [input, makerInput] = atoms;
  const takerIndex = all.indexOf(e.taker);
  const nativeDelta = lamportsAfter[takerIndex] - lamportsBefore[takerIndex];
  const credit = e.nativeOutput ? nativeDelta : atoms[2];
  const makerOutput = e.nativeOutput ? (e.nativeOutput.temporary ? atoms[2] : -credit) : atoms[3];
  const inputBefore = tokenSnapshot(pre.get(e.input.ata) ?? null, e.input, e.taker).atoms;
  requireEvidence(inputBefore >= u64(e.inputAtoms), "unexpected-taker-input-balance");
  requireEvidence(input === -u64(e.inputAtoms) && makerInput === -input, "unexpected-usdc-debit");
  requireEvidence(credit >= u64(e.minimumOutputAtoms), "insufficient-xstock-output");
  requireEvidence(credit === u64(e.outputAtoms) && makerOutput === -credit, "unexpected-xstock-credit");
  const idxOut = all.indexOf(e.output.ata);
  const rent = e.createsOutput === false ? zero : lamportsAfter[idxOut];
  const fee = rpcInteger(v.fee);
  requireEvidence(fee === e.feeLamports && e.taker !== e.wire.feePayer, "unexpected-network-fee");
  const takerRent = e.planning && e.rentPayer === e.taker ? rent : zero;
  requireEvidence(nativeDelta === (e.nativeOutput ? credit : -takerRent), "unexpected-taker-sol-change");
  const temporary = e.nativeOutput?.temporary;
  const temporaryRent = temporary ? rpcInteger(await rpc.getMinimumBalanceForRentExemption(BigInt(165),
    { commitment: "confirmed" }).send({ abortSignal })) : zero;
  if (temporary) requireEvidence(temporaryRent > zero && pre.get(temporary) === null && post.get(temporary) === null,
    "unexpected-temporary-account");
  const changes = all.map((key, i) => {
    let expected = zero;
    if (key === e.wire.feePayer) expected -= fee;
    if (key === e.rentPayer) expected -= rent;
    if (key === e.output.ata) expected += rent;
    if (e.nativeOutput && key === e.taker) expected += credit;
    if (e.nativeOutput && key === (temporary ? e.output.makerAta : e.maker)) expected -= credit;
    const difference = lamportsAfter[i] - lamportsBefore[i];
    requireEvidence(difference === expected, "unexpected-lamport-effects");
    if (post.has(key)) {
      requireEvidence((pre.get(key)?.lamports ?? zero) === lamportsBefore[i] &&
        (post.get(key)?.lamports ?? zero) === lamportsAfter[i], "lamport-snapshot-mismatch");
      if (key === e.taker || key === e.maker || key === e.rentPayer) {
        for (const row of [pre.get(key), post.get(key)]) {
          requireEvidence(!row || row.program === system && row.bytes.length === 0, "unexpected-signer-account-state");
        }
      }
    }
    return { key, difference };
  });
  const { extensions, size: expectedSize } = outputAccountLayout(e);
  if (output) requireEvidence(output.size === expectedSize && output.extensions.toSorted((a,b) => a-b).join(",") === extensions.join(","),
    "unexpected-ata-allocation");
  const cpi = checkedCpi(v.innerInstructions, e, rent, output?.size ?? 0, credit, temporaryRent);
  const minRent = e.createsOutput === false ? zero :
    await rpc.getMinimumBalanceForRentExemption(BigInt(expectedSize), { commitment: "confirmed" }).send({ abortSignal });
  requireEvidence(minRent === rent, "unexpected-ata-rent");
  // With an existing output account the simulation proves no rent is charged;
  // the order's rent field is then only a conservative estimate.
  requireEvidence(e.rentLamports !== null && (e.createsOutput === false ||
    (e.planning ? rent > zero || e.rentLamports === 0 : rent === BigInt(e.rentLamports) ||
      (e.output.tokenProgram === tokenPrograms[1] && expectedSize === 179 && rent - BigInt(e.rentLamports) === BigInt(71_120)))),
  "unverified-reported-rent");
  const buy = !e.nativeOutput && e.input.tokenProgram === tokenPrograms[0];
  return {
    balanceEffectCommitment: e.wire.lookupTableAddresses.length ? null : balanceEffectCommitment(readFinalizedBalanceEffects(v, e.wire)),
    cpiCommitment: cpiCommitment(v.innerInstructions),
    inputAtomsBefore: String(inputBefore), inputDebitAtoms: String(-input), outputCreditAtoms: String(credit),
    ...(buy ? { usdcAtomsBefore: String(inputBefore), usdcAtomsAfter: String(inputBefore + input), usdcDebitAtoms: String(-input),
    xstockAtomsBefore: String(output!.atoms - credit), xstockCreditAtoms: String(credit), xstockScaled: rawAtomsToScaledUi(String(credit), e.outputMintEvidence, e.now()) } : {}),
    takerSolLamportsBefore: String(lamportsBefore[takerIndex]), takerSolLamportsAfter: String(lamportsAfter[takerIndex]), feeLamports: String(fee),
    lamportChanges: changes.filter(item => item.difference !== zero).map(({key, difference}) => ({
      role: key === e.output.ata ? "output-ata" : key === e.wire.feePayer ? "market-maker" : "rent-payer", delta: String(difference),
    })),
    ...(e.planning ? { nativeOutput: !!e.nativeOutput,
      temporaryFunding: String(temporaryRent), temporaryRefund: String(temporaryRent) } : {}),
    ata: { address: e.output.ata, expectedSize, actualSize: output?.size ?? null, extensionIds: output?.extensions ?? [],
      rentLamports: String(rent), rentExemptionLamports: String(minRent), payer: e.rentPayer, reportedRentLamports: e.rentLamports,
      reportedDifferenceLamports: e.rentLamports === null ? null : String(rent - BigInt(e.rentLamports)) },
    cpi,
  };
}

export function checkLoadedAddresses(value: unknown, wire: ResolvedTransaction) {
  if (value == null && wire.lookupTableAddresses.length === 0) return;
  const loaded = object(value);
  for (const kind of ["writable", "readonly"] as const) {
    const list = loaded[kind];
    requireEvidence(Array.isArray(list) && list.length === wire.loadedAddresses[kind].length &&
      list.every((key, i) => key === wire.loadedAddresses[kind][i]), "simulation-loaded-address-mismatch");
  }
}

export async function simulateInspectedRfq(rpc: SimulationRpc, e: RfqSimulation) {
  let observation = null;
  let phase = "simulation-packet";
  try {
    const { encoded, wire, now, expiresAt, minContextSlot } = e;
    const parsed = decodeV0Transaction(encoded);
    requireEvidence(!parsed.slots[0].some(Boolean) &&
      !parsed.slots[wire.signers.indexOf(address(e.taker))]?.some(Boolean) &&
      Buffer.from(parsed.messageBytes).equals(wire.messageBytes),
      "packet-changed-or-signed");
    requireEvidence(now() < expiresAt, "stale-order-evidence");
    const temporary = e.nativeOutput?.temporary;
    // An idempotent create-ata keeps its payer in the message even when the
    // output account already exists. Its lamports are still reconciled below.
    const ataInstruction = wire.instructions.some(ix => ix.program === ataProgram);
    const allowed = new Set([e.taker, e.maker, e.input.ata, e.input.makerAta,
      ...(!e.nativeOutput ? [e.output.ata, e.output.makerAta] : temporary ? [e.output.makerAta, temporary] : []),
      ...(e.createsOutput === false && !ataInstruction ? [] : [e.rentPayer])]);
    const keys = wire.accounts.filter(account => account.writable).map(account => address(account.address));
    requireEvidence(keys.length === allowed.size && keys.every(key => allowed.has(key)), "unexpected-writable-accounts");
    const abortSignal = e.requestSignal ? AbortSignal.any([e.requestSignal, AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000);
    phase = "simulation-pre-accounts";
    const pre = await rpc.getMultipleAccounts(keys, { encoding: "base64", commitment: "confirmed", minContextSlot }).send({ abortSignal });
    requireEvidence(pre.context.slot >= minContextSlot && now() < expiresAt, "stale-before-simulation");
    if (e.planning && e.createsOutput && e.rentPayer === e.taker) {
      requireEvidence(pre.value.length === keys.length && pre.value[keys.indexOf(address(e.output.ata))] === null,
        "unexpected-existing-output-ata");
      const payer = snapshot(pre.value[keys.indexOf(address(e.taker))]);
      requireEvidence(!payer || payer.program === system && payer.bytes.length === 0, "unexpected-signer-account-state");
      const size = outputAccountLayout(e).size;
      const [rent, residual] = await Promise.all([size, 0].map(space =>
        rpc.getMinimumBalanceForRentExemption(BigInt(space), { commitment: "confirmed" }).send({ abortSignal })));
      const available = payer?.lamports ?? zero;
      const input = tokenSnapshot(snapshot(pre.value[keys.indexOf(address(e.input.ata))]), e.input, e.taker);
      requireEvidence(input.atoms >= u64(e.inputAtoms), "unexpected-taker-input-balance");
      requireEvidence(rpcInteger(rent) > zero && rpcInteger(residual) > zero && now() < expiresAt, "stale-simulation-evidence");
      if (available < rent + residual) return { ...safe, status: "requires-funding" as const,
        slot: String(pre.context.slot), inputAtomsBefore: String(input.atoms),
        available: String(available), rent: String(rent), residual: String(residual) };
    }
    phase = "simulation-rpc";
    const sim = await rpc.simulateTransaction(encoded as Base64EncodedWireTransaction, {
      ...configuration, minContextSlot: pre.context.slot, accounts: { addresses: keys, encoding: "base64" },
    }).send({ abortSignal });
    const v = sim.value as Record<string, unknown>;
    observation = { configuration, preSlot: String(pre.context.slot), slot: String(sim.context.slot),
      units: v.unitsConsumed == null ? null : String(rpcInteger(v.unitsConsumed)), missingProviderSignatures: true };
    requireEvidence(sim.context.slot >= pre.context.slot && sim.context.slot - pre.context.slot <= BigInt(4) && now() < expiresAt && v.replacementBlockhash == null, "stale-or-replaced-simulation");
    requireEvidence(v.err === null || typeof v.err === "string" || typeof v.err === "object", "missing-simulation-outcome");
    if (v.err !== null) return { ...safe, ...observation, status: "simulation-error" as const, phase, error: reportError(v.err),
      insufficientLamports: sim.value.logs?.some(line => /^Transfer: insufficient lamports\b/u.test(line.replace(/^Program log: /u, ""))) ?? false };
    requireEvidence(rpcInteger(v.unitsConsumed) > zero, "missing-simulation-compute-evidence");
    checkLoadedAddresses(v.loadedAddresses, wire);
    phase = "simulation-effects";
    const effects = await validateEffects(rpc, e, v, keys, pre.value, abortSignal);
    requireEvidence(now() < expiresAt, "stale-simulation-evidence");
    return { ...safe, ...observation, status: "verified" as const, effects };
  } catch (error) {
    return { ...safe, ...observation, status: "inconclusive" as const, phase,
      reason: error instanceof EvidenceFailure ? error.message : "rpc-or-evidence-unavailable" };
  }
}
