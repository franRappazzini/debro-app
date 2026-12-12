import type { SigningComparison } from "./signing-comparison.mts";

export const signingDiagnosticStages = [
  "packet-preparation-requested", "packet-preparation-accepted", "packet-preparation-failed",
  "signing-requested", "wallet-response-received", "signing-failed", "signing-cancelled",
  "message-comparison", "signature-verification-failed", "signing-page-hidden", "expired-before-submit",
  "submission-requested", "submission-accepted", "submission-failed",
] as const;

export const signingDiagnosticReasons = [
  "cancelled", "timeout", "unmounted", "sdk-rejected", "invalid-response",
  "invalid-signature", "modified-message-bytes", "modified-signature-slot", "unapproved-message", "expired", "server-rejected",
] as const;

export type SigningDiagnosticStage = typeof signingDiagnosticStages[number];
export type SigningDiagnosticReason = typeof signingDiagnosticReasons[number];
export type SigningDiagnosticResponseKind = "transaction" | "signature" | "invalid";

export interface SigningDiagnostic {
  traceId: string;
  stage: SigningDiagnosticStage;
  reason?: SigningDiagnosticReason;
  responseKind?: SigningDiagnosticResponseKind;
  byteLength?: number;
  comparison?: SigningComparison;
}

export function isSigningTraceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(value);
}

export function parseSigningDiagnostic(value: unknown): SigningDiagnostic | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const allowedFields = new Set(["action", "wallet", "operationId", "traceId", "stage", "reason", "responseKind", "byteLength", "comparison"]);
  if (!isSigningTraceId(record.traceId) ||
      Object.keys(record).some(key => !allowedFields.has(key)) ||
      !signingDiagnosticStages.includes(record.stage as SigningDiagnosticStage) ||
      (record.reason !== undefined && !signingDiagnosticReasons.includes(record.reason as SigningDiagnosticReason)) ||
      (record.stage === "message-comparison"
        ? record.reason !== "modified-message-bytes" || !isComparison(record.comparison)
        : record.comparison !== undefined) ||
      (record.responseKind !== undefined && (typeof record.responseKind !== "string" ||
        !["transaction", "signature", "invalid"].includes(record.responseKind))) ||
      (record.byteLength !== undefined &&
        (!Number.isSafeInteger(record.byteLength) || Number(record.byteLength) < 0 || Number(record.byteLength) > 1_000_000))) {
    return null;
  }
  return {
    traceId: record.traceId,
    ...(record.comparison === undefined ? {} : { comparison: record.comparison as SigningComparison }),
    stage: record.stage as SigningDiagnosticStage,
    ...(record.reason === undefined ? {} : { reason: record.reason as SigningDiagnosticReason }),
    ...(record.responseKind === undefined ? {} : { responseKind: record.responseKind as SigningDiagnosticResponseKind }),
    ...(record.byteLength === undefined ? {} : { byteLength: Number(record.byteLength) }),
  };
}

// Treat the entire client event as untrusted. No extra keys or free-form strings reach runtime logs.
const count = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 1232;
const flag = (v: unknown) => typeof v === "boolean";
const flags = (v: unknown) => Array.isArray(v) && v.length <= 12 && v.every(flag);
const pair = (v: unknown) => Array.isArray(v) && v.length === 2 && v.every(count);
const position = (v: unknown) => v === null || count(v);
const oneOf = (...values: string[]) => (v: unknown) => typeof v === "string" && values.includes(v);

function matches(value: unknown, fields: Record<string, (v: unknown) => boolean>) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(fields).length &&
    Object.entries(fields).every(([key, check]) => Object.hasOwn(value, key) && check((value as Record<string, unknown>)[key]));
}

function counts(value: unknown) {
  return matches(value, {
    packetBytes: count, messageBytes: count, version: v => v === 0, signers: count, readonlySigners: count,
    readonlyNonSigners: count, staticAccounts: count, instructions: count, tables: count,
    writableLookups: count, readonlyLookups: count,
  });
}

function instruction(value: unknown) {
  return matches(value, {
    program: oneOf("lighthouse", "compute-budget", "other"),
    change: oneOf("added", "removed", "modified", "reindexed", "moved", "unchanged"),
    from: position, to: position, dataBytes: pair, accounts: pair, dataEqual: flag, accountsEqual: flag, indicesEqual: flag,
  });
}

const validity = oneOf("valid", "invalid", "missing", "unavailable");
function isComparison(value: unknown): value is SigningComparison {
  return matches(value, {
    original: counts, returned: counts, connector: oneOf("wallet-connect", "privy", "wallet-standard"),
    featureVersion: oneOf("1.0.0", "unknown"), originalOccupied: flags, returnedOccupied: flags, slotsEqual: flags,
    messageEqual: flag, signersEqual: flag, payerEqual: flag, blockhashEqual: flag, staticAccountsEqual: flag,
    tablesEqual: flag, writableIndexesEqual: flag, readonlyIndexesEqual: flag, signatureOnOriginal: validity,
    signatureOnReturned: validity, truncated: flag,
    instructions: v => Array.isArray(v) && v.length <= 7 && v.every(instruction),
  });
}
