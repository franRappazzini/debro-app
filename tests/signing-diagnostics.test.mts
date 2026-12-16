import assert from "node:assert/strict";
import { test } from "node:test";
import { parseSigningDiagnostic } from "../lib/transactions/signing-diagnostics.mts";

const traceId = "d1f164e0-0e8a-4a2d-b910-f5826c3691bd";

test("signing diagnostics accept only sanitized, allowlisted lifecycle fields", () => {
  assert.deepEqual(parseSigningDiagnostic({
    traceId, stage: "wallet-response-received", responseKind: "signature", byteLength: 64,
  }), { traceId, stage: "wallet-response-received", responseKind: "signature", byteLength: 64 });
  assert.equal(parseSigningDiagnostic({ traceId, stage: "signing-failed", reason: "sdk-rejected" })?.reason, "sdk-rejected");
  for (const invalid of [
    { traceId: "wallet-address", stage: "wallet-response-received" },
    { traceId, stage: "arbitrary", reason: "sdk-rejected" },
    { traceId, stage: "signing-failed", reason: "raw-provider-error" },
    { traceId, stage: "wallet-response-received", responseKind: "transaction", byteLength: -1 },
    { traceId, stage: "wallet-response-received", responseKind: "transaction", signedTransaction: "secret" },
  ]) assert.equal(parseSigningDiagnostic(invalid), null);
});
