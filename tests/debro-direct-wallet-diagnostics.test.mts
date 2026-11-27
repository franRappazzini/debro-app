import assert from "node:assert/strict";
import test from "node:test";
import { describeWireResponse } from "../lib/debro-direct/wire.mts";
import { logWalletSignDiagnostic } from "../lib/debro-direct/wallet/diagnostics.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

function captureWarnings() {
  const lines: string[] = [];
  const original = console.warn;
  console.warn = (line) => { lines.push(line); };
  return { lines, restore: () => { console.warn = original; } };
}

test("sign-response diagnostics contain only closed structural facts", async () => {
  const unsigned = await makeUnsignedFixture();
  const message = unsigned.bytes.subarray(65);
  const multi = new Uint8Array(1 + 128 + message.length);
  multi[0] = 2;
  multi.set(new Uint8Array(64).fill(0x11), 1);
  multi.set(new Uint8Array(64).fill(0x22), 65);
  multi.set(message, 129);

  const diagnostic = describeWireResponse(multi, unsigned.bytes);
  assert.equal(diagnostic.container, "uint8array");
  assert.equal(diagnostic.exact64, false);
  assert.equal(diagnostic.signatureCount, 2);
  assert.equal(diagnostic.parser, "invalid");
  assert.equal(diagnostic.reason, "signature-count");

  const capture = captureWarnings();
  try {
    logWalletSignDiagnostic("signature-count", diagnostic);
  } finally {
    capture.restore();
  }
  assert.equal(capture.lines.length, 1);
  const line = capture.lines[0];
  const entry = JSON.parse(line);
  assert.equal(entry.event, "debro_direct_wallet_sign_response");
  assert.equal(entry.code, "signature-count");
  assert.equal(entry.signatureCount, 2);
  assert.equal(entry.parser, "invalid");
  assert.equal(entry.reason, "signature-count");
  assert.equal(typeof entry.byteLength, "number");
  assert.equal(typeof entry.messageMatchesUnsigned, "boolean");
  // No signature bytes, transaction bytes or encodings of them are present.
  assert.equal(line.includes(Buffer.from(multi.subarray(1, 65)).toString("base64")), false);
  assert.equal(line.includes(Buffer.from(multi.subarray(1, 65)).toString("hex")), false);
  assert.equal(line.includes(Buffer.from(message).toString("base64")), false);
  assert.equal(line.includes(Buffer.from(message).toString("hex")), false);
  assert.doesNotMatch(line, /1111111111111/u);
});

test("diagnostics never interpolate untrusted object names or raw text", async () => {
  const unsigned = await makeUnsignedFixture();
  class SuspiciousWalletResponse {
    readonly secret = "private-key-or-signature-material";
  }
  const diagnostic = describeWireResponse(new SuspiciousWalletResponse(), unsigned.bytes);
  assert.equal(diagnostic.container, "object");
  const capture = captureWarnings();
  try {
    logWalletSignDiagnostic("unexpected-response-shape", diagnostic);
    logWalletSignDiagnostic("not-a-closed-code" as never, diagnostic);
  } finally {
    capture.restore();
  }
  assert.equal(capture.lines.length, 1, "unknown codes are dropped");
  assert.doesNotMatch(capture.lines[0], /Suspicious|private-key|signature-material/u);
});
