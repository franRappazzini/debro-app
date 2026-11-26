import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";
import { registerHooks } from "node:module";

registerHooks({ resolve: resolveServerOnly });

const { readPrivySignerConfig, PRIVY_SIGNER_ENV_NAMES, PRIVY_DEVNET_CAIP2 } =
  await import("../lib/debro-direct/faucet/privy-signer-config.mts");
const { getFaucetPayoutSigner, readFaucetConfig } =
  await import("../lib/debro-direct/faucet/server-config.mts");

const authorizationPrivateKey = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
const full = {
  DEBRO_DIRECT_FAUCET_PRIVY_WALLET_ID: "w".repeat(24),
  DEBRO_DIRECT_FAUCET_PRIVY_APP_ID: "a".repeat(24),
  DEBRO_DIRECT_FAUCET_PRIVY_APP_SECRET: "server-only-secret",
  DEBRO_DIRECT_FAUCET_PRIVY_AUTHORIZATION_PRIVATE_KEY: authorizationPrivateKey,
  DEBRO_DIRECT_FAUCET_PRIVY_POLICY_ID: "p".repeat(24),
  DEBRO_DIRECT_FAUCET_PRIVY_OWNER_KEY_QUORUM_ID: "o".repeat(24),
  DEBRO_DIRECT_FAUCET_PRIVY_SIGNER_KEY_QUORUM_ID: "s".repeat(24),
  DEBRO_DIRECT_FAUCET_PRIVY_NETWORK: PRIVY_DEVNET_CAIP2,
};

test("Owner-pinned replacement distributor is independently validated before any signer use", () => {
  assert.equal(readPrivySignerConfig(full).ok, true);
  assert.equal(readPrivySignerConfig({}).ok, false);
  const amounts = readFileSync(new URL("../lib/debro-direct/faucet/amounts.mts", import.meta.url), "utf8");
  assert.match(amounts, /OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS: string \\| null = "Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv";/u);
  assert.match(amounts, /FAUCET_DISTRIBUTOR_ADDRESS = "Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv";/u);
  assert.match(amounts, /LEGACY_DISTRIBUTOR_ADDRESS = "fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN";/u);
  assert.deepEqual(readPrivySignerConfig({ ...full,
    DEBRO_DIRECT_FAUCET_PRIVY_POLICY_ID: undefined,
  }), { ok: false, reason: "policy-id-missing" });
});

test("missing runtime policy prevents a signer, and the public faucet remains disabled", () => {
  const disabled = { ...full, DEBRO_DIRECT_FAUCET_PRIVY_POLICY_ID: undefined };\n  const saved = new Map(Object.entries(disabled).map(([key]) => [key, process.env[key]]));
  try {
    for (const [key, value] of Object.entries(disabled)) {\n      if (value === undefined) delete process.env[key];\n      else process.env[key] = value;\n    }
    assert.equal(getFaucetPayoutSigner(), null);
    assert.equal(readFaucetConfig(null).ok, false);
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  assert.equal(PRIVY_SIGNER_ENV_NAMES.length, 8);
  for (const name of PRIVY_SIGNER_ENV_NAMES) assert.match(name, /^DEBRO_DIRECT_FAUCET_PRIVY_/u);
  const example = readFileSync(new URL("../.env.example", import.meta.url), "utf8");
  assert.doesNotMatch(example, /NEXT_PUBLIC_.*PRIVY_.*AUTHORIZATION/u);
});
