import test from "node:test";
import assert from "node:assert/strict";
import { parseTesterIds, permitsVerifiedIdentity } from "../lib/auth/mainnet-enrollment.mts";

const owner = "did:privy:fixture-owner";
const tester = "did:privy:fixture-tester";
const env = {
  DEBRO_ENVIRONMENT: "gecko-mainnet", VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "gecko-mainnet", NEXT_PUBLIC_DEBRO_CANARY: "true",
  DEBRO_CANARY_NETWORK: "mainnet", DEBRO_MAINNET_ACCESS_MODE: "privy-enrolled",
  DEBRO_MAINNET_TESTER_IDS: JSON.stringify([owner, tester]),
};

test("accepts only exact enrolled verified IDs", () => {
  assert.equal(permitsVerifiedIdentity(env, owner), true);
  assert.equal(permitsVerifiedIdentity(env, tester), true);
  for (const id of ["did:privy:other", owner.toUpperCase(), owner + " ", "owner@example.test", ""]) {
    assert.equal(permitsVerifiedIdentity(env, id), false);
  }
});

test("malformed, empty, duplicate or wildcard enrollment fails closed", () => {
  for (const raw of [undefined, "", "[]", "{}", "null", "[1]", '["*"]',
    JSON.stringify([owner, owner]), JSON.stringify([owner, "invalid"]), " ".repeat(32_769)]) {
    assert.equal(parseTesterIds(raw), null);
    assert.equal(permitsVerifiedIdentity({ ...env, DEBRO_MAINNET_TESTER_IDS: raw }, owner), false);
  }
});

test("removing enrollment denies the next evaluation", () => {
  assert.equal(permitsVerifiedIdentity({ ...env, DEBRO_MAINNET_TESTER_IDS: JSON.stringify([tester]) }, owner), false);
});

test("enrolled mode fails closed outside exact intended environment", () => {
  for (const change of [
    { VERCEL_ENV: "production" }, { VERCEL_GIT_COMMIT_REF: "main" },
    { DEBRO_ENVIRONMENT: "development" }, { NEXT_PUBLIC_DEBRO_CANARY: "false" },
    { DEBRO_CANARY_NETWORK: "devnet" }, { DEBRO_MAINNET_ACCESS_MODE: "unknown" },
  ]) assert.equal(permitsVerifiedIdentity({ ...env, ...change }, owner), false);
});

test("legacy configuration unchanged; accidental tester list without mode denied", () => {
  assert.equal(permitsVerifiedIdentity({}, owner), true);
  assert.equal(permitsVerifiedIdentity({ DEBRO_ENVIRONMENT: "gecko-mainnet" }, owner), true);
  assert.equal(permitsVerifiedIdentity({ DEBRO_MAINNET_TESTER_IDS: JSON.stringify([owner]) }, owner), false);
});
