import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { Base64EncodedWireTransaction } from "@solana/kit";
import { readDevelopmentTransactionProfile } from "../lib/transactions/development-transaction-profile.mts";
import type { DevelopmentTransactionApproval } from "../lib/transactions/development-transaction-profile.mts";

const url = "https://development-rpc.invalid/mainnet";
const pin = createHash("sha256").update(url).digest("hex");
const env = {
  VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_COMMIT_REF: "development",
  VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
  VERCEL_PROJECT_ID: "prj_fixture", VERCEL_DEPLOYMENT_ID: "dpl_fixture", VERCEL_GIT_COMMIT_SHA: "a".repeat(40),
  DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "true", DEBRO_DEVELOPMENT_TRADING_ENABLED: "true",
  NEXT_PUBLIC_PRIVY_APP_ID: "app", NEXT_PUBLIC_PRIVY_CLIENT_ID: "client", DEBRO_DEVELOPMENT_PRIVY_APP_ID: "app",
  DEBRO_DEVELOPMENT_PRIVY_CLIENT_ID: "client", DEBRO_DEVELOPMENT_PRIVY_APP_SECRET: "fixture",
  DEBRO_DEVELOPMENT_RPC_URL: url, DEBRO_DEVELOPMENT_RPC_ORIGIN: new URL(url).origin,
  DEBRO_DEVELOPMENT_RPC_URL_SHA256: pin,
};
const approval = {
  projectId: env.VERCEL_PROJECT_ID, deploymentId: env.VERCEL_DEPLOYMENT_ID, commit: env.VERCEL_GIT_COMMIT_SHA,
  appId: "app", clientId: "client", rpcFingerprint: pin, expiresAt: 500, mode: "intake",
  handover: { intakeStopped: true, dispatchStopped: true, signingWindowsClosed: true,
    outstandingAttempts: "resolved", finalizedSlot: "120" },
} satisfies DevelopmentTransactionApproval;

test("Development intake is exact, time-bound and requires separately reviewed handover evidence", () => {
  assert.equal(readDevelopmentTransactionProfile(env, approval, 1)?.mode, "intake");
  assert.equal(readDevelopmentTransactionProfile(env, null, 1), null);
  assert.equal(readDevelopmentTransactionProfile(env, approval, 500), null);
  assert.equal(readDevelopmentTransactionProfile(env, { ...approval, handover: undefined }, 1), null);
  for (const override of [
    { VERCEL_TARGET_ENV: undefined }, { VERCEL_ENV: "production" }, { VERCEL_GIT_COMMIT_REF: "gecko-mainnet" },
    { VERCEL_GIT_COMMIT_SHA: "b".repeat(40) }, { VERCEL_PROJECT_ID: "prj_other" },
    { VERCEL_DEPLOYMENT_ID: "dpl_other" }, { DEBRO_CANARY_DATABASE_URL: "canary-fixture" },
    { NEXT_PUBLIC_PRIVY_APP_ID: "other" }, { DEBRO_DEVELOPMENT_RPC_URL: "https://other.invalid/" },
    { DEBRO_DEVELOPMENT_TRADING_ENABLED: undefined }, { DEBRO_DEVELOPMENT_TRADING_ENABLED: "false" },
    { DEBRO_DEVELOPMENT_TRADING_ENABLED: "on" }, { DEBRO_DEVELOPMENT_MAINNET_READS_ENABLED: "false" },
  ]) assert.equal(readDevelopmentTransactionProfile({ ...env, ...override }, approval, 1), null);
});

test("a separately bound recovery mode never grants intake and does not depend on market activation", () => {
  const recovery = { ...approval, mode: "recovery", handover: undefined } as const;
  const held = { ...env, DEBRO_DEVELOPMENT_TRADING_ENABLED: "false", DEBRO_DEVELOPMENT_JUPITER_MARKET_ENABLED: "false" };
  assert.equal(readDevelopmentTransactionProfile(held, recovery, 1)?.mode, "recovery");
  assert.equal(readDevelopmentTransactionProfile(held, approval, 1), null);
  assert.equal(readDevelopmentTransactionProfile(env, recovery, 1), null);
});

test("a held financial RPC can reconcile finalized evidence without simulating or sending a packet", async () => {
  const { createDevelopmentTransactionRpc } = await import("../lib/transactions/development-transaction-rpc.mts");
  const methods: string[] = [];
  const rpc = createDevelopmentTransactionRpc(url, () => false, async (target, options) => {
    assert.equal(target, url);
    assert.equal(options?.redirect, "error");
    const { id, method } = JSON.parse(String(options?.body));
    methods.push(method);
    return Response.json({ jsonrpc: "2.0", id, result: "fixture-genesis" });
  });
  await assert.rejects(rpc.sendTransaction("packet" as Parameters<typeof rpc.sendTransaction>[0]).send(),
    /unsupported-development-rpc-method/u);
  await assert.rejects(rpc.simulateTransaction("packet" as Base64EncodedWireTransaction, { encoding: "base64" }).send(),
    /unsupported-development-rpc-method/u);
  assert.equal(await rpc.getGenesisHash().send(), "fixture-genesis");
  assert.deepEqual(methods, ["getGenesisHash"]);
});
