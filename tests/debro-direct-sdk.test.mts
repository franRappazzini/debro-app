import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  DEVNET_CONFIG,
  DEVNET_DSTOCK_MINT,
  DEVNET_DUSDC_MINT,
  DEVNET_PROGRAM_ID,
  formatAtoms,
  IDL_SHA256,
} from "@debro-direct/sdk";
import {
  DIRECT_DEVNET_CHAIN,
  DIRECT_DUSDC_MINT,
  DIRECT_DSTOCK_MINT,
  DIRECT_MARKET_ID,
  DIRECT_PROGRAM_ID,
} from "../lib/debro-direct/config.mts";
import { makeUnsignedFixture } from "./fixtures/debro-direct.mts";

const root = new URL("../", import.meta.url);
const tarball = readFileSync(new URL("vendor/debro-direct-sdk-0.1.0.tgz", root));
const lock = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));

test("vendored SDK tarball matches the recorded SHA-256 and is not fetched from npm", () => {
  assert.equal(
    createHash("sha256").update(tarball).digest("hex"),
    "928b069d62ee0464fca36ce6572cd9ebddb707c5619ceb7a4097a4d9e279a57d",
  );
  const entry = lock.packages["node_modules/@debro-direct/sdk"];
  assert.equal(entry.resolved, "file:vendor/debro-direct-sdk-0.1.0.tgz");
  assert.match(entry.integrity, /^sha512-/u);
  assert.equal(entry.version, "0.1.0");
  assert.deepEqual(entry.dependencies, {
    "@solana-program/token": "0.18.0",
    "@solana/kit": "8.6.0",
  });
});

test("Kit 5 stays at the app root while the SDK and alias keep Kit 8", () => {
  assert.equal(lock.packages["node_modules/@solana/kit"].version, "5.5.1");
  assert.equal(lock.packages["node_modules/@debro-direct/solana-kit"].version, "8.6.0");
  assert.equal(lock.packages["node_modules/@debro-direct/sdk/node_modules/@solana/kit"].version, "8.6.0");
  assert.match(lock.packages["node_modules/@debro-direct/solana-kit"].resolved, /@solana\/kit/u);
});

test("integration configuration matches the pinned SDK deployment exactly", () => {
  assert.equal(DIRECT_PROGRAM_ID, String(DEVNET_PROGRAM_ID));
  assert.equal(DIRECT_MARKET_ID, String(DEVNET_CONFIG.marketAddress));
  assert.equal(DIRECT_DSTOCK_MINT, String(DEVNET_DSTOCK_MINT));
  assert.equal(DIRECT_DUSDC_MINT, String(DEVNET_DUSDC_MINT));
  assert.equal(DIRECT_DEVNET_CHAIN, "solana:devnet");
  assert.equal(IDL_SHA256, "07a9049734e077c8dce1b07663fbf138dc34e147a0459823972607f78aaed843");
});

test("SDK compiles a deterministic unsigned v0 wire transaction with one empty signature slot", async () => {
  const first = await makeUnsignedFixture();
  const second = await makeUnsignedFixture();
  assert.equal(first.version, 0);
  assert.equal(first.bytes[0], 1);
  assert.ok(first.bytes.subarray(1, 65).every((byte) => byte === 0));
  assert.equal(first.byteLength, first.bytes.length);
  assert.deepEqual(first.requiredSigners, [first.feePayer]);
  assert.equal(first.lastValidBlockHeight, BigInt(100));
  assert.deepEqual([...first.bytes], [...second.bytes]);
  assert.equal(formatAtoms(BigInt(2000)), "0.002000");
});
