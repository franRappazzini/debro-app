/**
 * Structural inspection, safe normalization and privacy-safe structural diffs
 * for a wallet's signing response.
 *
 * This module performs no cryptography: a nonzero signature slot and an
 * unchanged message only prove that the response is structurally plausible.
 * Ed25519 verification happens in `wallet/signature.mts` against the exact
 * original message and the expected signer's public key. Callers must only
 * treat a response as usable after that verification succeeds.
 *
 * Some sign-only wallets return a bare 64-byte Ed25519 signature instead of a
 * signed wire transaction. That is not broadcastable until the exact original
 * message bytes are reattached (see `buildSignedWire`). This parses the wire
 * header only and never imports either Kit major version.
 *
 * Diagnostics here contain closed categories and bounded counts only: no
 * signature bytes, no full transaction bytes, no base64/hex encodings, no
 * addresses, blockhash values or instruction data.
 */

import { base58Decode, base58Encode } from "./address.mts";

/** Public, well-known program id. Used only for internal comparison, never logged. */
const COMPUTE_BUDGET_PROGRAM = "ComputeBudget111111111111111111111111111111";

export type SignedWireKind = "structurally-valid" | "raw-64-byte-signature" | "invalid";
export type WireInvalidReason =
  | "none"
  | "raw-signature"
  | "signature-count"
  | "signature-count-encoding"
  | "too-short"
  | "zero-signature"
  | "version"
  | "message-mismatch";

export type ResponseContainer =
  | "uint8array" | "arraybuffer" | "number-array" | "string" | "object" | "null" | "unknown";

export type MessageDiffCategory =
  | "none"
  | "version"
  | "header"
  | "account-keys"
  | "fee-payer"
  | "recent-blockhash"
  | "instruction-count"
  | "instruction-program"
  | "instruction-accounts"
  | "instruction-data"
  | "lookup-section"
  | "non-canonical"
  | "unparseable";

export interface WireInspection {
  readonly kind: SignedWireKind;
  /** Base58 of the single signature slot, when present. Not a verified signature. */
  readonly signature: string | null;
  /** Whether the returned message bytes equal the compiled unsigned message. */
  readonly messageMatchesUnsigned: boolean;
  /** Structural inspection never claims cryptographic verification. */
  readonly cryptographicallyVerified: false;
  readonly byteLength: number;
  /** Closed reason code for an `invalid` classification. */
  readonly reason: WireInvalidReason;
}

/** Closed, non-secret description of which message component differed. */
export interface MessageStructuralDiff {
  readonly category: MessageDiffCategory;
  readonly versionMatches: boolean | null;
  readonly headerMatches: boolean | null;
  readonly accountKeyCountMatches: boolean | null;
  readonly accountKeysMatch: boolean | null;
  readonly feePayerMatches: boolean | null;
  readonly blockhashMatches: boolean | null;
  readonly instructionCountMatches: boolean | null;
  readonly firstDifferentInstructionIndex: number | null;
  readonly instructionProgramMatches: boolean | null;
  readonly instructionAccountsMatch: boolean | null;
  readonly instructionDataMatches: boolean | null;
  readonly lookupCountMatches: boolean | null;
  readonly lookupAddressesMatch: boolean | null;
  readonly unsignedAccountKeyCount: number | null;
  readonly signedAccountKeyCount: number | null;
  readonly unsignedInstructionCount: number | null;
  readonly signedInstructionCount: number | null;
  readonly unsignedLookupCount: number | null;
  readonly signedLookupCount: number | null;
  /** Closed classification of instructions added by the wallet response. */
  readonly addedInstructionCount: number | null;
  readonly addedComputeBudgetLimitCount: number | null;
  readonly addedComputeBudgetPriceCount: number | null;
  readonly addedComputeBudgetOtherCount: number | null;
  readonly addedUnknownProgramCount: number | null;
  readonly addedAccountKeyCount: number | null;
  /** Whether the reviewed sequence was found; fallback counts are not attributed. */
  readonly addedInstructionsAlignment: "matched" | "fallback" | null;
  readonly addedInstructionsAllComputeBudget: boolean | null;
}

/** Non-secret structural facts about an untrusted wallet response. */
export interface WireDiagnostic {
  readonly container: ResponseContainer;
  readonly byteLength: number | null;
  readonly textLength: number | null;
  readonly exact64: boolean;
  readonly signatureCount: number | null;
  readonly signaturePrefixCanonical: boolean | null;
  readonly signaturePrefixMatches: boolean | null;
  readonly hasV0Header: boolean | null;
  readonly messageMatchesUnsigned: boolean | null;
  readonly parser: SignedWireKind | "not-decodable";
  readonly reason: WireInvalidReason | "unsupported-container";
  readonly messageDiff: MessageStructuralDiff | null;
}

const MAX_STRUCTURAL_COUNT = 2048;

function containerOf(value: unknown): ResponseContainer {
  if (value === null) return "null";
  if (value instanceof Uint8Array) return "uint8array";
  if (value instanceof ArrayBuffer) return "arraybuffer";
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 255)
      ? "number-array" : "object";
  }
  if (typeof value === "string") return "string";
  if (typeof value === "object") return "object";
  return "unknown";
}

function byteLengthOf(value: unknown, container: ResponseContainer): number | null {
  if (container === "uint8array" || container === "arraybuffer" || container === "number-array") {
    return (value as { readonly byteLength?: number; readonly length?: number }).byteLength ??
      (value as { readonly length?: number }).length ?? null;
  }
  return null;
}

function looksLikeResponse(bytes: Uint8Array | null): bytes is Uint8Array {
  if (!bytes) return false;
  if (bytes.length === 64) return true;
  return bytes.length > 65 && bytes[0] === 1 && isVersionedV0Message(bytes.subarray(65));
}

function decodeText(value: string): Uint8Array | null {
  // Privy/Wallet Standard responses are byte arrays. A few sign-only providers
  // still return base64 or base58 text. Both alphabets overlap, so try each and
  // prefer the decoding that actually looks like a signed response. Encoding
  // alone is never evidence: Ed25519 verification still decides acceptance.
  let base64: Uint8Array | null = null;
  try {
    if (/^[A-Za-z0-9+/]+={0,2}$/u.test(value) && value.length % 4 === 0) {
      const binary = atob(value);
      base64 = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      if (looksLikeResponse(base64)) return base64;
    }
  } catch { /* fall through to base58 */ }
  const base58 = base58Decode(value);
  if (looksLikeResponse(base58)) return base58;
  return base64 ?? base58;
}

/** Normalize a wallet response to bytes. Unsupported containers return null. */
export function normalizeResponseBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (Array.isArray(value) &&
      value.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0 && item <= 255)) {
    return Uint8Array.from(value);
  }
  if (typeof value === "string") return decodeText(value);
  return null;
}

interface CompactRead { readonly value: number; readonly next: number; readonly canonical: boolean }

function readCompact(bytes: Uint8Array, offset: number): CompactRead | null {
  let value = 0;
  let shift = 0;
  let index = offset;
  const widthLimit = 3;
  let width = 0;
  while (width < widthLimit) {
    const byte = bytes[index];
    if (byte === undefined) return null;
    value += (byte & 0x7f) * 2 ** shift;
    width += 1;
    index += 1;
    if ((byte & 0x80) === 0) {
      const minimal = value < 128 ? 1 : value < 16384 ? 2 : 3;
      return { value, next: index, canonical: width === minimal };
    }
    shift += 7;
  }
  return null;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] !== b[index]) return false;
  }
  return true;
}

function isVersionedV0Message(message: Uint8Array): boolean {
  // Solana encodes the version in the high bit of the first message byte; v0
  // is 0x80. There is no separate version byte in the wire format.
  const header = message[0];
  return header !== undefined && (header & 0x80) !== 0 && (header & 0x7f) === 0;
}

interface ParsedInstruction {
  readonly programIndex: number;
  readonly accountIndices: readonly number[];
  readonly data: Uint8Array;
}
interface ParsedLookup {
  readonly address: Uint8Array;
  readonly writable: readonly number[];
  readonly readonly: readonly number[];
}
interface ParsedMessage {
  readonly version: number;
  readonly header: readonly [number, number, number];
  readonly accounts: readonly Uint8Array[];
  readonly blockhash: Uint8Array;
  readonly instructions: readonly ParsedInstruction[];
  readonly lookups: readonly ParsedLookup[];
  readonly canonical: boolean;
}

/** Parse only the v0 message structure; no value is retained for diagnostics. */
function parseMessage(bytes: Uint8Array): ParsedMessage | null {
  if (bytes.length < 4) return null;
  // Byte 0 is the version/prefix; the three header counters follow it.
  const header = [bytes[1]!, bytes[2]!, bytes[3]!] as const;
  let offset = 4;
  let canonical = true;

  const keys = readCompact(bytes, offset);
  if (!keys || keys.value > MAX_STRUCTURAL_COUNT) return null;
  offset = keys.next;
  canonical &&= keys.canonical;
  const accounts: Uint8Array[] = [];
  for (let index = 0; index < keys.value; index += 1) {
    if (offset + 32 > bytes.length) return null;
    accounts.push(bytes.subarray(offset, offset + 32));
    offset += 32;
  }
  if (offset + 32 > bytes.length) return null;
  const blockhash = bytes.subarray(offset, offset + 32);
  offset += 32;

  const instructionCount = readCompact(bytes, offset);
  if (!instructionCount || instructionCount.value > MAX_STRUCTURAL_COUNT) return null;
  offset = instructionCount.next;
  canonical &&= instructionCount.canonical;
  const instructions: ParsedInstruction[] = [];
  for (let index = 0; index < instructionCount.value; index += 1) {
    const programIndex = bytes[offset];
    if (programIndex === undefined) return null;
    offset += 1;
    const accountCount = readCompact(bytes, offset);
    if (!accountCount || accountCount.value > MAX_STRUCTURAL_COUNT) return null;
    offset = accountCount.next;
    canonical &&= accountCount.canonical;
    const accountIndices: number[] = [];
    for (let slot = 0; slot < accountCount.value; slot += 1) {
      const accountIndex = bytes[offset];
      if (accountIndex === undefined) return null;
      accountIndices.push(accountIndex);
      offset += 1;
    }
    const dataLength = readCompact(bytes, offset);
    if (!dataLength || dataLength.value > MAX_STRUCTURAL_COUNT) return null;
    offset = dataLength.next;
    canonical &&= dataLength.canonical;
    if (offset + dataLength.value > bytes.length) return null;
    const data = bytes.subarray(offset, offset + dataLength.value);
    offset += dataLength.value;
    instructions.push({ programIndex, accountIndices, data });
  }

  const lookupCount = readCompact(bytes, offset);
  if (!lookupCount || lookupCount.value > MAX_STRUCTURAL_COUNT) return null;
  offset = lookupCount.next;
  canonical &&= lookupCount.canonical;
  const lookups: ParsedLookup[] = [];
  for (let index = 0; index < lookupCount.value; index += 1) {
    if (offset + 32 > bytes.length) return null;
    const lookupAddress = bytes.subarray(offset, offset + 32);
    offset += 32;
    const readIndices = (): number[] | null => {
      const count = readCompact(bytes, offset);
      if (!count || count.value > MAX_STRUCTURAL_COUNT) return null;
      offset = count.next;
      canonical &&= count.canonical;
      const result: number[] = [];
      for (let slot = 0; slot < count.value; slot += 1) {
        const value = bytes[offset];
        if (value === undefined) return null;
        result.push(value);
        offset += 1;
      }
      return result;
    };
    const writable = readIndices();
    const readonly = readIndices();
    if (!writable || !readonly) return null;
    lookups.push({ address: lookupAddress, writable, readonly });
  }
  if (offset !== bytes.length) return null;
  return { version: bytes[0]!, header, accounts, blockhash, instructions, lookups, canonical };
}

function bounded(value: number): number | null {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_STRUCTURAL_COUNT ? value : null;
}

function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function sameParsedInstruction(
  left: ParsedMessage, a: ParsedInstruction, right: ParsedMessage, b: ParsedInstruction,
): boolean {
  const key = (message: ParsedMessage, index: number) => {
    const account = message.accounts[index];
    return account ? base58Encode(account) : null;
  };
  return key(left, a.programIndex) === key(right, b.programIndex) &&
    a.accountIndices.length === b.accountIndices.length &&
    a.accountIndices.every((index, slot) => key(left, index) === key(right, b.accountIndices[slot]!)) &&
    sameBytes(a.data, b.data);
}

/**
 * Classify instructions added by the wallet response by closed category. Extra
 * instructions may be prepended (wallet setup fees) or appended; the reviewed
 * instruction sequence is located by resolved program/account identity, never
 * by raw byte offsets or emitted values.
 */
function describeAddedInstructions(expected: ParsedMessage, actual: ParsedMessage, extraCount: number) {
  let limit = 0;
  let price = 0;
  let other = 0;
  let unknown = 0;
  let alignedStart = -1;
  for (let start = 0; start <= extraCount; start += 1) {
    if (expected.instructions.every((instruction, index) => {
      const candidate = actual.instructions[start + index];
      return Boolean(candidate && sameParsedInstruction(expected, instruction, actual, candidate));
    })) {
      alignedStart = start;
      break;
    }
  }
  const fallbackStart = actual.instructions.length - extraCount;
  const matchStart = alignedStart >= 0 ? alignedStart : fallbackStart;
  const addedIndices = actual.instructions
    .map((_, index) => index)
    .filter((index) => index < matchStart || index >= matchStart + expected.instructions.length);
  for (const index of addedIndices) {
    const instruction = actual.instructions[index]!;
    const program = actual.accounts[instruction.programIndex];
    if (!program || base58Encode(program) !== COMPUTE_BUDGET_PROGRAM) {
      unknown += 1;
      continue;
    }
    const discriminator = instruction.data[0];
    if (discriminator === 2 && instruction.data.length === 5) limit += 1;
    else if (discriminator === 3 && instruction.data.length === 9) price += 1;
    else other += 1;
  }
  return {
    addedInstructionCount: bounded(extraCount),
    addedComputeBudgetLimitCount: bounded(limit),
    addedComputeBudgetPriceCount: bounded(price),
    addedComputeBudgetOtherCount: bounded(other),
    addedUnknownProgramCount: bounded(unknown),
    addedAccountKeyCount: bounded(actual.accounts.length - expected.accounts.length),
    addedInstructionsAlignment: (alignedStart >= 0 ? "matched" : "fallback") as "matched" | "fallback",
    addedInstructionsAllComputeBudget: extraCount > 0 && alignedStart >= 0
      ? unknown === 0 && other === 0 && limit + price > 0 : null,
  };
}

/** Compare two v0 messages and name the first differing component, never its value. */
export function describeMessageDifference(unsigned: Uint8Array, signed: Uint8Array): MessageStructuralDiff {
  const expected = parseMessage(unsigned);
  const actual = parseMessage(signed);
  const empty: MessageStructuralDiff = {
    category: "unparseable",
    versionMatches: null,
    headerMatches: null, accountKeyCountMatches: null, accountKeysMatch: null, feePayerMatches: null,
    blockhashMatches: null, instructionCountMatches: null, firstDifferentInstructionIndex: null,
    instructionProgramMatches: null, instructionAccountsMatch: null, instructionDataMatches: null,
    lookupCountMatches: null, lookupAddressesMatch: null,
    unsignedAccountKeyCount: null, signedAccountKeyCount: null,
    unsignedInstructionCount: null, signedInstructionCount: null, unsignedLookupCount: null,
    signedLookupCount: null,
    addedInstructionCount: null, addedComputeBudgetLimitCount: null, addedComputeBudgetPriceCount: null,
    addedComputeBudgetOtherCount: null, addedUnknownProgramCount: null, addedAccountKeyCount: null,
    addedInstructionsAlignment: null, addedInstructionsAllComputeBudget: null,
  };
  if (!expected || !actual) return empty;

  const versionMatches = expected.version === actual.version;
  const headerMatches = sameNumbers(expected.header, actual.header);
  const accountKeyCountMatches = expected.accounts.length === actual.accounts.length;
  const accountKeysMatch = accountKeyCountMatches &&
    expected.accounts.every((key, index) => sameBytes(key, actual.accounts[index]!));
  const feePayerMatches = Boolean(expected.accounts[0] && actual.accounts[0] &&
    sameBytes(expected.accounts[0], actual.accounts[0]!));
  const blockhashMatches = sameBytes(expected.blockhash, actual.blockhash);
  const instructionCountMatches = expected.instructions.length === actual.instructions.length;
  const lookupCountMatches = expected.lookups.length === actual.lookups.length;
  const lookupAddressesMatch = expected.lookups.every((lookup, index) =>
    Boolean(actual.lookups[index] && sameBytes(lookup.address, actual.lookups[index]!.address)));
  const base = {
    versionMatches, headerMatches, accountKeyCountMatches, accountKeysMatch, feePayerMatches, blockhashMatches,
    instructionCountMatches, firstDifferentInstructionIndex: null as number | null,
    instructionProgramMatches: null as boolean | null, instructionAccountsMatch: null as boolean | null,
    instructionDataMatches: null as boolean | null, lookupCountMatches, lookupAddressesMatch,
    unsignedAccountKeyCount: bounded(expected.accounts.length),
    signedAccountKeyCount: bounded(actual.accounts.length),
    unsignedInstructionCount: bounded(expected.instructions.length),
    signedInstructionCount: bounded(actual.instructions.length),
    unsignedLookupCount: bounded(expected.lookups.length),
    signedLookupCount: bounded(actual.lookups.length),
    ...(actual.instructions.length > expected.instructions.length
      ? describeAddedInstructions(expected, actual, actual.instructions.length - expected.instructions.length)
      : {
        addedInstructionCount: null, addedComputeBudgetLimitCount: null, addedComputeBudgetPriceCount: null,
        addedComputeBudgetOtherCount: null, addedUnknownProgramCount: null, addedAccountKeyCount: null,
        addedInstructionsAlignment: null, addedInstructionsAllComputeBudget: null,
      }),
  };

  let category: MessageDiffCategory = "none";
  if (!expected.canonical || !actual.canonical) category = "non-canonical";
  else if (!versionMatches) category = "version";
  else if (!headerMatches) category = "header";
  else if (!feePayerMatches) category = "fee-payer";
  else if (!accountKeysMatch || !accountKeyCountMatches) category = "account-keys";
  else if (!blockhashMatches) category = "recent-blockhash";
  else if (!instructionCountMatches) category = "instruction-count";
  else {
    for (let index = 0; index < expected.instructions.length; index += 1) {
      const before = expected.instructions[index]!;
      const after = actual.instructions[index]!;
      const program = before.programIndex === after.programIndex;
      const accounts = sameNumbers(before.accountIndices, after.accountIndices);
      const data = sameBytes(before.data, after.data);
      if (!program || !accounts || !data) {
        base.firstDifferentInstructionIndex = bounded(index);
        base.instructionProgramMatches = program;
        base.instructionAccountsMatch = accounts;
        base.instructionDataMatches = data;
        category = !program ? "instruction-program" : !accounts ? "instruction-accounts" : "instruction-data";
        break;
      }
    }
    if (category === "none" && (!lookupCountMatches || !lookupAddressesMatch ||
      expected.lookups.some((lookup, index) => {
        const other = actual.lookups[index]!;
        return !sameNumbers(lookup.writable, other.writable) || !sameNumbers(lookup.readonly, other.readonly);
      }))) category = "lookup-section";
  }
  return { ...base, category };
}

/** Describe an untrusted response using only closed structural facts. */
export function describeWireResponse(value: unknown, unsigned: Uint8Array): WireDiagnostic {
  const container = containerOf(value);
  const byteLength = byteLengthOf(value, container);
  const textLength = typeof value === "string" ? value.length : null;
  const bytes = normalizeResponseBytes(value);
  const hasWireShape = Boolean(bytes && bytes.length > 65);
  const base: WireDiagnostic = {
    container, byteLength, textLength,
    exact64: bytes?.length === 64,
    signatureCount: bytes && hasWireShape ? readCompact(bytes, 0)?.value ?? null : null,
    signaturePrefixCanonical: hasWireShape ? bytes![0] === 1 : null,
    signaturePrefixMatches: hasWireShape ? bytes![0] === unsigned[0] : null,
    hasV0Header: null,
    messageMatchesUnsigned: null,
    parser: "not-decodable",
    reason: "unsupported-container",
    messageDiff: null,
  };
  if (!bytes || !hasWireShape) return base;
  const result = inspectSignedWire(bytes, unsigned);
  // Diagnostic-only: use the actual shortvec width so a non-canonical prefix
  // does not shift the structural diff by a byte.
  const signedHeader = readCompact(bytes, 0);
  const unsignedHeader = readCompact(unsigned, 0);
  const signedMessage = signedHeader ? bytes.subarray(signedHeader.next + 64) : null;
  const unsignedMessage = unsignedHeader ? unsigned.subarray(unsignedHeader.next + 64) : null;
  return {
    ...base,
    hasV0Header: signedMessage ? isVersionedV0Message(signedMessage) : false,
    messageMatchesUnsigned: result.kind === "structurally-valid",
    parser: result.kind,
    reason: result.reason,
    messageDiff: signedMessage && unsignedMessage
      ? describeMessageDifference(unsignedMessage, signedMessage) : null,
  };
}

/** Decode the SDK's base64 wire bytes without importing a Kit codec. */
export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/** Check only the structure of a wallet response. Never claims verification. */
export function inspectSignedWire(signed: Uint8Array, unsigned: Uint8Array): WireInspection {
  const byteLength = signed.length;
  if (byteLength === 64) {
    return {
      kind: "raw-64-byte-signature",
      signature: base58Encode(signed),
      messageMatchesUnsigned: false,
      cryptographicallyVerified: false,
      byteLength,
      reason: "raw-signature",
    };
  }

  const unsignedCount = readCompact(unsigned, 0);
  const signedCount = readCompact(signed, 0);
  if (signedCount?.value !== unsignedCount?.value || !signedCount || !unsignedCount || signedCount.value !== 1) {
    return invalid(signedCount?.value ?? null, byteLength, "signature-count");
  }
  // The server verifier requires a canonical one-byte count. A wallet that
  // re-encodes it as a multi-byte shortvec shifts the message offset; classify
  // that distinctly instead of mislabelling it as a changed message field.
  if (signed[0] !== 1 || unsigned[0] !== 1) {
    return invalid(signedCount.value, byteLength, "signature-count-encoding");
  }
  if (byteLength < 66) return invalid(signedCount.value, byteLength, "too-short");

  const signature = signed.subarray(1, 65);
  const allZero = signature.every((byte) => byte === 0);
  const signedMessage = signed.subarray(65);
  const unsignedMessage = unsigned.subarray(65);
  if (allZero) return invalid(signedCount.value, byteLength, "zero-signature");
  if (!isVersionedV0Message(signedMessage)) return invalid(signedCount.value, byteLength, "version");
  if (!sameBytes(signedMessage, unsignedMessage)) return invalid(signedCount.value, byteLength, "message-mismatch");

  return {
    kind: "structurally-valid",
    signature: base58Encode(signature),
    messageMatchesUnsigned: true,
    cryptographicallyVerified: false,
    byteLength,
    reason: "none",
  };
}

function invalid(
  signatureCount: number | null, byteLength: number, reason: WireInvalidReason,
): WireInspection {
  return {
    kind: "invalid",
    signature: null,
    messageMatchesUnsigned: false,
    cryptographicallyVerified: false,
    byteLength,
    reason,
  };
}

/**
 * Rebuild a broadcastable v0 wire from a raw 64-byte Ed25519 signature and the
 * EXACT original unsigned bytes. Only the single signature slot is filled.
 */
export function buildSignedWire(signature: Uint8Array, unsigned: Uint8Array): Uint8Array | null {
  if (signature.length !== 64 || unsigned.length < 66 || readCompact(unsigned, 0)?.value !== 1 ||
    unsigned[0] !== 1 || !isVersionedV0Message(unsigned.subarray(65)) ||
    unsigned.subarray(1, 65).some((byte) => byte !== 0)) return null;
  const wire = new Uint8Array(unsigned.length);
  wire[0] = 1;
  wire.set(signature, 1);
  wire.set(unsigned.subarray(65), 65);
  return wire;
}
