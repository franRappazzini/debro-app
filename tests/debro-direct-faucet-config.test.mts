import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { base58Decode } from "../lib/debro-direct/address.mts";
import {
  evaluateFaucetEnv, FAUCET_ENV_NAMES,
} from "../lib/debro-direct/faucet/gates.mts";
import {
  FAUCET_DISTRIBUTOR_ADDRESS, FORBIDDEN_MINT_AUTHORITY, FORBIDDEN_UPGRADE_AUTHORITY, isAllowedDistributor,
} from "../lib/debro-direct/faucet/amounts.mts";
import { faucetStatus } from "../lib/debro-direct/faucet/status.mts";

const base = {
  DEBRO_DIRECT_FAUCET_ENABLED: "1",
  DEBRO_DIRECT_FAUCET_OWNER_APPROVED: "owner-approved-h3d-devnet",
  DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS: FAUCET_DISTRIBUTOR_ADDRESS,
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "dev3",
};
const verifiedAuthority = "frannq65UH1SSUTEikChgy5h6xrx11pNpWyZ3bytUys";

test("both on-chain authority roles resolve to the verified address and are excluded", () => {
  assert.equal(FORBIDDEN_MINT_AUTHORITY, verifiedAuthority);
  assert.equal(FORBIDDEN_UPGRADE_AUTHORITY, verifiedAuthority);
  assert.equal(isAllowedDistributor(FORBIDDEN_MINT_AUTHORITY), false);
  assert.equal(isAllowedDistributor(FORBIDDEN_UPGRADE_AUTHORITY), false);
  assert.equal(isAllowedDistributor(verifiedAuthority), false);
});

test("distribution is disabled by default and without explicit owner approval", () => {
  assert.deepEqual(evaluateFaucetEnv({}), { ok: false, reason: "disabled" });
  assert.deepEqual(evaluateFaucetEnv({ ...base, DEBRO_DIRECT_FAUCET_ENABLED: "true" }), { ok: false, reason: "disabled" });
  assert.deepEqual(evaluateFaucetEnv({ ...base, DEBRO_DIRECT_FAUCET_OWNER_APPROVED: "yes" }), { ok: false, reason: "owner-approval-missing" });
});

test("distributor cannot be either authority, the program or a token mint", () => {
  for (const address of [verifiedAuthority, "debNap92avBR7XyNqzy59U78UsE62bjzcAThWRwFvRk",
    "6mgRpCZpjBCdRYuuqDCNgbm9MoUS6h9iY7Tw3n8tw5Tb", "bad", undefined]) {
    assert.deepEqual(evaluateFaucetEnv({ ...base, DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS: address }),
      { ok: false, reason: "configuration-invalid" });
  }
});

test("activation additionally requires the exact distributor, dev3 Preview, and provisioned signer", () => {
  assert.deepEqual(evaluateFaucetEnv(base), { ok: false, reason: "distribution-not-activated" });
  assert.equal(evaluateFaucetEnv(base, true).ok, true);
  for (const overrides of [
    { VERCEL_ENV: "production" },
    { VERCEL_GIT_COMMIT_REF: "development" },
    { VERCEL_GIT_COMMIT_REF: undefined },
    { DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS: "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf" },
  ]) {
    assert.deepEqual(evaluateFaucetEnv({ ...base, ...overrides }, true),
      { ok: false, reason: "configuration-invalid" });
  }
  assert.equal(FAUCET_ENV_NAMES.length, 3);
  const source = readFileSync(new URL("../lib/debro-direct/faucet/gates.mts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /process\.env\.DEBRO_DIRECT_FAUCET_DISTRIBUTOR_KEY/u);
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.doesNotMatch(example, /DEBRO_DIRECT_FAUCET_DISTRIBUTOR_KEY/u,
    "the environment example must not provision an obsolete private-key variable");
});

test("the original funded distributor is pinned and the old replacement wallet is gone", () => {
  assert.equal(FAUCET_DISTRIBUTOR_ADDRESS, "fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN");
  assert.equal(base58Decode(FAUCET_DISTRIBUTOR_ADDRESS)?.length, 32);
  const amounts = readFileSync(new URL("../lib/debro-direct/faucet/amounts.mts", import.meta.url), "utf8");
  assert.doesNotMatch(amounts, /Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv/u);
  assert.doesNotMatch(amounts, /OWNER_APPROVED_PRIVY|LEGACY_DISTRIBUTOR/u);
});

test("the example provisions one blank server-only keypair secret and no Privy signer settings", () => {
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.match(example, /^DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64=$/mu);
  assert.equal(example.match(/DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64/gu)?.length, 1);
  assert.doesNotMatch(example, /NEXT_PUBLIC_.*KEYPAIR/u);
  assert.doesNotMatch(example, /DEBRO_DIRECT_FAUCET_PRIVY_(WALLET|POLICY|APP|OWNER|SIGNER|AUTHORIZATION)/u);
});

test("public status never claims availability or exposes endpoints and secrets", () => {
  const status = faucetStatus("claim-store-unavailable");
  assert.equal(status.available, false);
  assert.equal(status.reason, "claim-store-unavailable");
  assert.deepEqual(status.amounts.map((item) => item.amount), ["2", "20"]);
  assert.equal(status.cooldownHours, 24);
  assert.doesNotMatch(JSON.stringify(status), /https?:\/\/|wss?:\/\/|KEY|SECRET/u);
});

test("no faucet module imports Mainnet configuration or a signing key", () => {
  const root = new URL("../lib/debro-direct/faucet/", import.meta.url);
  for (const name of ["gates.mts", "server-config.mts", "access.mts", "inventory.mts", "service.mts",
    "devnet-keypair-signer.mts"]) {
    const source = readFileSync(new URL(name, root), "utf8");
    assert.doesNotMatch(source, /solana:mainnet|api\.mainnet/u, name);
    assert.doesNotMatch(source, /process\.env\.[A-Z_]*DISTRIBUTOR_KEY/u, name);
  }
  const signer = readFileSync(new URL("devnet-keypair-signer.mts", root), "utf8");
  assert.doesNotMatch(signer, /NEXT_PUBLIC_|console\.|process\.stdout/u);
});
