export const signingDiagnosticStages = [
  "packet-preparation-requested", "packet-preparation-accepted", "packet-preparation-failed",
  "signing-requested", "wallet-response-received", "signing-failed", "signing-cancelled",
  "signature-verification-failed", "signing-page-hidden", "expired-before-submit",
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
}

export function isSigningTraceId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/iu.test(value);
}

export function parseSigningDiagnostic(value: unknown): SigningDiagnostic | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const allowedFields = new Set(["action", "wallet", "operationId", "traceId", "stage", "reason", "responseKind", "byteLength"]);
  if (!isSigningTraceId(record.traceId) ||
      Object.keys(record).some(key => !allowedFields.has(key)) ||
      !signingDiagnosticStages.includes(record.stage as SigningDiagnosticStage) ||
      (record.reason !== undefined && !signingDiagnosticReasons.includes(record.reason as SigningDiagnosticReason)) ||
      (record.responseKind !== undefined &&
        !["transaction", "signature", "invalid"].includes(String(record.responseKind))) ||
      (record.byteLength !== undefined &&
        (!Number.isSafeInteger(record.byteLength) || Number(record.byteLength) < 0 || Number(record.byteLength) > 1_000_000))) {
    return null;
  }
  return {
    traceId: record.traceId,
    stage: record.stage as SigningDiagnosticStage,
    ...(record.reason === undefined ? {} : { reason: record.reason as SigningDiagnosticReason }),
    ...(record.responseKind === undefined ? {} : { responseKind: record.responseKind as SigningDiagnosticResponseKind }),
    ...(record.byteLength === undefined ? {} : { byteLength: Number(record.byteLength) }),
  };
}
