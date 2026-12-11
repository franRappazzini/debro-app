import { integer, u64 } from "../transactions/amounts.mts";
import { walletNetworks, type WalletNetwork } from "../portfolio/networks.mts";
import { object, parseMint, tokenPrograms } from "./catalog.mts";

export const clockAddress = "SysvarC1ock11111111111111111111111111111111";
const evidenceAgeMs = 30_000;
const clockAgeMs = 60_000;
const clockFutureSkewMs = 5_000;
const one = BigInt(1);
const zero = BigInt(0);

export type MintIdentity = {
  readonly cluster: WalletNetwork;
  readonly mint: string;
  readonly decimals: number;
  readonly tokenProgram: string;
};

type MintClock = { readonly unixTimestamp: bigint; readonly slot: bigint; readonly observedAt: number; readonly validUntil: number };

export type MintAmountEvidence = MintIdentity & {
  readonly clock: MintClock;
  readonly multiplier: number;
  readonly scaled: boolean;
  readonly validUntil: number;
  readonly nextMultiplierAt?: number;
};

export function decimalAmount(atoms: bigint, decimals: number): string {
  integer(decimals, 0, 255);
  const digits = atoms.toString().padStart(decimals + 1, "0");
  return decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`.replace(/\.?0+$/u, "") : digits;
}

function decimalParts(ui: string) {
  if (typeof ui !== "string" || ui.length > 512 || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/u.test(ui)) {
    throw new Error("Invalid decimal amount");
  }
  const [whole, fraction = ""] = ui.split(".");
  return { whole, fraction: fraction.replace(/0+$/u, "") };
}

function exactDecimalAtoms(ui: string, decimals: number): bigint {
  const { whole, fraction } = decimalParts(ui);
  if (fraction.length > decimals) throw new Error("Fractional atom");
  const digits = whole + fraction.padEnd(decimals, "0");
  return u64(digits.replace(/^0+(?=\d)/u, ""));
}

function i64(value: unknown): bigint {
  if (!(typeof value === "bigint" || typeof value === "number" && Number.isSafeInteger(value) ||
        typeof value === "string" && /^-?(?:0|[1-9][0-9]{0,18})$/u.test(value))) throw new Error("Invalid timestamp");
  const result = BigInt(value);
  if (result < -(one << BigInt(63)) || result >= one << BigInt(63)) throw new Error("Invalid timestamp");
  return result;
}

export function readMintClock(value: unknown, slot: bigint, observedAt: number): MintClock {
  const account = object(value);
  const parsed = object(object(account.data).parsed);
  const info = object(parsed.info);
  if (account.owner !== "Sysvar1111111111111111111111111111111111111" || account.executable !== false ||
      parsed.type !== "clock" || typeof slot !== "bigint" || slot < zero ||
      u64(String(info.slot)) !== slot) throw new Error("Invalid mint clock");
  const unixTimestamp = i64(info.unixTimestamp);
  const timeMs = integer(Number(unixTimestamp) * 1_000, 0);
  integer(observedAt, 0);
  if (timeMs > observedAt + clockFutureSkewMs || timeMs + clockAgeMs <= observedAt) throw new Error("Stale mint clock");
  return { unixTimestamp, slot, observedAt, validUntil: Math.min(observedAt + evidenceAgeMs, timeMs + clockAgeMs) };
}

function multiplier(value: unknown) {
  if (!(typeof value === "number" || typeof value === "string" && value.length <= 32 &&
      /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(value))) throw new Error("Invalid multiplier");
  const number = Number(value);
  if (!Number.isFinite(number) || number < 2.2250738585072014e-308) throw new Error("Invalid multiplier");
  return number;
}

// These extensions have no second UI scale. Their transfer and authority
// behavior still requires independent review for any transaction.
const displayExtensions = new Set([
  "metadataPointer", "tokenMetadata", "permanentDelegate", "defaultAccountState",
  "pausableConfig", "confidentialTransferMint", "transferHook", "scaledUiAmountConfig",
]);

export function readMintAmountEvidence(value: unknown, expected: MintIdentity, clock: MintClock): MintAmountEvidence {
  const mint = parseMint(value);
  if (!mint || mint.decimals !== expected.decimals || mint.tokenProgram !== expected.tokenProgram) {
    throw new Error("Mint mismatch");
  }
  const data = object(object(value).data);
  const raw = object(object(data.parsed).info).extensions;
  if (raw !== undefined && (!Array.isArray(raw) || raw.length > displayExtensions.size)) throw new Error("Unsupported mint extensions");
  const extensions = new Map<string, Record<string, unknown>>();
  for (const entry of raw ?? []) {
    const { extension, state } = object(entry);
    if (typeof extension !== "string" || !displayExtensions.has(extension) || extensions.has(extension)) {
      throw new Error("Unsupported mint extension");
    }
    extensions.set(extension, object(state));
  }
  // Agave may omit the entire extension list if TLV enumeration fails.
  if ((extensions.size && mint.tokenProgram !== tokenPrograms[1]) ||
      (!extensions.size && Number(data.space) !== 82)) throw new Error("Unverified mint extensions");
  const config = extensions.get("scaledUiAmountConfig");
  const evidence = { ...expected, clock, validUntil: clock.validUntil };
  if (!config) return { ...evidence, scaled: false, multiplier: 1 };

  const current = multiplier(config.multiplier);
  const next = multiplier(config.newMultiplier);
  const activatesAt = i64(config.newMultiplierEffectiveTimestamp);
  if (clock.unixTimestamp >= activatesAt) return { ...evidence, scaled: true, multiplier: next };
  // Withhold the old multiplier once wall time reaches a known activation,
  // even if the finalized Clock has yet to reach it.
  const validUntil = Math.min(clock.validUntil, Number(activatesAt) * 1_000);
  const activationMs = Number(activatesAt) * 1_000;
  return { ...evidence, validUntil, scaled: true, multiplier: current,
    ...(current !== next && Number.isSafeInteger(activationMs) ? { nextMultiplierAt: activationMs } : {}) };
}

function assertFresh(evidence: MintAmountEvidence, now: number) {
  integer(now, 0);
  if (now < evidence.clock.observedAt || now >= evidence.validUntil) throw new Error("Stale mint evidence");
}

// Match num_traits::pow's binary64 multiplication order.
function decimalFactor(decimals: number): number {
  if (decimals === 0) return 1;
  let power = 10;
  let exponent = decimals;
  while (exponent % 2 === 0) {
    power *= power;
    exponent /= 2;
  }
  let factor = power;
  while (exponent > 1) {
    exponent = Math.floor(exponent / 2);
    power *= power;
    if (exponent % 2 === 1) factor *= power;
  }
  return factor;
}

function binaryRatio(value: number) {
  if (!Number.isFinite(value) || value < 0) throw new Error("Invalid scaled amount");
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const bias = Number((bits >> BigInt(52)) & BigInt(2047));
  const implicitBit = one << BigInt(52);
  const significand = (bits & (implicitBit - one)) + (bias === 0 ? zero : implicitBit);
  const shift = bias === 0 ? -1074 : bias - 1075;
  return { numerator: significand << BigInt(Math.max(0, shift)), denominator: one << BigInt(Math.max(0, -shift)) };
}

// Rust's fixed formatting of a binary64 value uses nearest with ties to even.
function formatScaled(value: number, decimals: number): string {
  const ratio = binaryRatio(value);
  const numerator = ratio.numerator * BigInt(10) ** BigInt(decimals);
  const denominator = ratio.denominator;
  const quotient = numerator / denominator;
  const twiceRemainder = (numerator % denominator) * BigInt(2);
  const roundUp = twiceRemainder > denominator || (twiceRemainder === denominator && quotient % BigInt(2) === one);
  return decimalAmount(quotient + (roundUp ? one : zero), decimals);
}

/** Exact economic quantity before display rounding. */
export function mintQuantityRatio(atoms: string, evidence: MintAmountEvidence, now: number) {
  assertFresh(evidence, now);
  const scale = evidence.scaled ? binaryRatio(multiplier(evidence.multiplier))
    : { numerator: one, denominator: one };
  return {
    numerator: u64(atoms) * scale.numerator,
    denominator: BigInt(10) ** BigInt(integer(evidence.decimals, 0, 255)) * scale.denominator,
  };
}

export function rawAtomsToScaledUi(atoms: string, evidence: MintAmountEvidence, now: number): string {
  assertFresh(evidence, now);
  const raw = u64(atoms);
  const decimals = integer(evidence.decimals, 0, 255);
  if (!evidence.scaled) return decimalAmount(raw, decimals);
  const scaled = Math.trunc(Number(raw) * multiplier(evidence.multiplier));
  return formatScaled(scaled / decimalFactor(decimals), decimals);
}

function scaledUiAtoms(ui: string, evidence: MintAmountEvidence): bigint {
  const decimals = integer(evidence.decimals, 0, 255);
  if (!evidence.scaled) return exactDecimalAtoms(ui, decimals);
  decimalParts(ui);
  const divisor = multiplier(evidence.multiplier) / decimalFactor(decimals);
  if (!Number.isFinite(divisor) || divisor <= 0) throw new Error("Unrepresentable multiplier");
  const raw = Number(ui) / divisor;
  // Reject the range where f64 cannot distinguish adjacent atoms, including
  // the on-chain saturating cast at 2^64. Use exact atoms directly there.
  if (!Number.isFinite(raw) || raw >= Number.MAX_SAFE_INTEGER + 1) throw new Error("Unrepresentable raw amount");
  return u64(String(Math.trunc(raw)));
}

// An optional, independently established raw balance bounds a sell conversion.
// A future Sell Max action should use that balance directly.
export function scaledUiToRawAtoms(ui: string, evidence: MintAmountEvidence, now: number, maximumAtoms?: string): string {
  assertFresh(evidence, now);
  const raw = scaledUiAtoms(ui, evidence);
  if (maximumAtoms !== undefined && raw > u64(maximumAtoms)) throw new Error("Amount exceeds raw balance");
  return String(raw);
}

export function nativeUsdcToRawAtoms(ui: string, evidence: MintAmountEvidence, now: number): string {
  assertFresh(evidence, now);
  const network = walletNetworks[evidence.cluster];
  if (!network || evidence.mint !== network.usdcMint || evidence.tokenProgram !== network.usdcProgram ||
      evidence.decimals !== network.usdcDecimals || evidence.scaled) throw new Error("Invalid native USDC mint");
  return String(exactDecimalAtoms(ui, network.usdcDecimals));
}

/**
 * Exact raw atoms for a typed UI amount: floors the exact ratio of the decimal
 * to the verified multiplier. The binary64 multiplier is decoded without
 * multiplying or dividing any balance or input using floating-point arithmetic.
 * Freshness is the caller's concern, so previews can use the same math.
 */
export function uiToRawAtoms(ui: string, decimals: number, scale: { multiplier: number; scaled: boolean }): string {
  integer(decimals, 0, 255);
  if (!scale.scaled) return String(exactDecimalAtoms(ui, decimals));
  const { whole, fraction } = decimalParts(ui);
  const factor = binaryRatio(multiplier(scale.multiplier));
  const numerator = BigInt(whole + fraction) * BigInt(10) ** BigInt(decimals) * factor.denominator;
  const denominator = BigInt(10) ** BigInt(fraction.length) * factor.numerator;
  return String(u64(String(numerator / denominator)));
}

// Indicative order sizing uses the same exact floor after checking freshness.
export function investmentUiToRawAtoms(ui: string, evidence: MintAmountEvidence, now: number): string {
  assertFresh(evidence, now);
  return uiToRawAtoms(ui, evidence.decimals, evidence);
}

export function minimumScaledUi(atoms: string, evidence: MintAmountEvidence, now: number): string {
  assertFresh(evidence, now);
  const raw = u64(atoms);
  if (!evidence.scaled) return decimalAmount(raw, evidence.decimals);
  const factor = binaryRatio(multiplier(evidence.multiplier));
  const floor = raw * factor.numerator / factor.denominator;
  // For minimums, preserve the lower of the exact floor and the program display.
  const programUi = rawAtomsToScaledUi(atoms, evidence, now);
  const [whole, fraction = ""] = programUi.split(".");
  const programAtoms = BigInt(whole + fraction.padEnd(evidence.decimals, "0"));
  return decimalAmount(floor < programAtoms ? floor : programAtoms, evidence.decimals);
}
