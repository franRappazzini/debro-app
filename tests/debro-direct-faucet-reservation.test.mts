import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import type { DurableClaimStore, ReservationResult } from "../lib/debro-direct/faucet/durable-store-core.mts";
import {
  DEFAULT_CLAIM_POLICY,
} from "../lib/debro-direct/faucet/policy.mts";
import type { FaucetConfigResult } from "../lib/debro-direct/faucet/gates.mts";
import type { FaucetInventoryDTO } from "../lib/debro-direct/faucet/inventory-rules.mts";
import {
  reserveFaucetClaim,
  type ReservationInput,
} from "../lib/debro-direct/faucet/service.mts";

const wallet = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const other = "976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8";
const userId = "did:privy:synthetic-a";
const key = "reservation-key-0000001";

const inventoryOk: FaucetInventoryDTO = {
  genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
  mintsVerified: true, inventorySufficient: true, solSufficient: true,
  missingRecipientAccounts: true, distributorBalanceLamports: "100000000",
};
const configOk: FaucetConfigResult = {
  ok: true, config: { distributor: other, policy: DEFAULT_CLAIM_POLICY },
};

function stubStore(result: ReservationResult = { kind: "reserved", record: {
  idempotencyKey: key, wallet, userId, createdAt: 1_800_000_000_000,
  status: "pending", signature: null,
} }): { readonly store: DurableClaimStore; readonly calls: () => number } {
  let calls = 0;
  const store = {
    async list() { throw new Error("unexpected snapshot read"); },
    async insertIfAbsent() { throw new Error("unexpected direct insert"); },
    async update() { throw new Error("unexpected update"); },
    async find() { return null; },
    async close() {},
    async reserve() { calls += 1; return result; },
  } as unknown as DurableClaimStore;
  return { store, calls: () => calls };
}

function input(over: Partial<ReservationInput> = {}): ReservationInput {
  return {
    token: "valid-token",
    wallet,
    idempotencyKey: key,
    config: configOk,
    store: stubStore().store,
    access: async () => ({ ok: true, reason: null, userId, wallet }),
    inventory: async () => inventoryOk,
    now: () => 1_800_000_000_000,
    ...over,
  };
}

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("an authenticated, associated recipient reserves once with a safe pending outcome", async () => {
  const { store, calls } = stubStore();
  let accessToken: string | undefined;
  let checkedWallet: string | null = null;
  const result = await reserveFaucetClaim(input({
    store,
    access: async (token, requested) => {
      accessToken = token;
      checkedWallet = requested as string;
      return { ok: true, reason: null, userId, wallet };
    },
  }));
  assert.deepEqual(result, { kind: "reserved", idempotencyKey: key, distributed: false });
  assert.equal(calls(), 1, "reserve is called exactly once");
  assert.equal(accessToken, "valid-token");
  assert.equal(checkedWallet, wallet);
});

test("unauthenticated and unassociated recipients fail before reserving", async () => {
  for (const [access, expected] of [
    [async () => ({ ok: false, reason: "unauthenticated" as const, userId: null, wallet: null }), "unauthenticated"],
    [async () => ({ ok: false, reason: "invalid-wallet" as const, userId: null, wallet: null }), "invalid-wallet"],
    [async () => ({ ok: false, reason: "unauthorized-wallet" as const, userId: null, wallet: null }), "unauthorized-wallet"],
  ] as const) {
    const { store, calls } = stubStore();
    assert.deepEqual(await reserveFaucetClaim(input({ store, access })), {
      kind: "unavailable", reason: expected,
    });
    assert.equal(calls(), 0);
  }
});

test("inventory, mint, SOL and RPC failures fail closed before reserving", async () => {
  const cases: readonly [Partial<FaucetInventoryDTO> | { readonly error: string }, string][] = [
    [{ error: "rpc" }, "rpc-failure"],
    [{ mintsVerified: false }, "mint-verification-failed"],
    [{ inventorySufficient: false }, "inventory-exhausted"],
    [{ solSufficient: false }, "insufficient-distributor-sol"],
  ];
  for (const [over, expected] of cases) {
    const { store, calls } = stubStore();
    const result = await reserveFaucetClaim(input({
      store,
      inventory: async () => ({ ...inventoryOk, ...over }),
    }));
    assert.deepEqual(result, { kind: "unavailable", reason: expected });
    assert.equal(calls(), 0);
  }
});

test("an invalid idempotency key is denied without a store call", async () => {
  for (const bad of [undefined, "", "short", "has spaces in key", "x".repeat(65)]) {
    const { store, calls } = stubStore();
    assert.deepEqual(await reserveFaucetClaim(input({ store, idempotencyKey: bad })), {
      kind: "denied", reason: "invalid-request",
    });
    assert.equal(calls(), 0);
  }
});

test("store decisions are mapped exactly and database errors never leak", async () => {
  const replayRecord = {
    idempotencyKey: key, wallet, userId, createdAt: 1_800_000_000_000,
    status: "pending" as const, signature: null,
  };
  const replay = stubStore({ kind: "replay", record: replayRecord });
  assert.deepEqual(await reserveFaucetClaim(input({ store: replay.store })), {
    kind: "replay", idempotencyKey: key, distributed: false,
  });
  assert.equal(replay.calls(), 1);

  const denied = stubStore({ kind: "denied", reason: "cooldown" });
  assert.deepEqual(await reserveFaucetClaim(input({ store: denied.store })), {
    kind: "denied", reason: "cooldown",
  });

  const failing = stubStore();
  (failing.store as unknown as { reserve: () => Promise<never> }).reserve = async () => {
    throw new Error("db.internal secret-password connection refused");
  };
  const failed = await reserveFaucetClaim(input({ store: failing.store }));
  assert.deepEqual(failed, { kind: "unavailable", reason: "claim-store-unavailable" });
  assert.doesNotMatch(JSON.stringify(failed), /db\.internal|secret-password|connection refused/u);
});

test("missing store and disabled configuration fail closed before authentication", async () => {
  let accessCalls = 0;
  const access = async () => {
    accessCalls += 1;
    return { ok: true, reason: null, userId, wallet };
  };
  const noStore = await reserveFaucetClaim(input({ store: null, access }));
  assert.deepEqual(noStore, { kind: "unavailable", reason: "claim-store-unavailable" });
  const disabled = await reserveFaucetClaim(input({
    config: { ok: false, reason: "disabled" }, access,
  }));
  assert.deepEqual(disabled, { kind: "unavailable", reason: "disabled" });
  assert.equal(accessCalls, 0);
});

test("internal reservation never exposes wallet, user id or SQL details", async () => {
  const result = await reserveFaucetClaim(input());
  assert.doesNotMatch(JSON.stringify(result), new RegExp(`${wallet}|${userId}|postgres|password|secret`, "iu"));
});

test("only the server-side gated entry point can invoke the internal reservation", () => {
  const route = source("app/api/debro-direct/faucet/claim/route.ts");
  assert.match(route, /executeFaucetRequest/u);
  assert.doesNotMatch(route, /reserveFaucetClaim|\.reserve\(/u);
  assert.doesNotMatch(route, /getFaucetClaimStore|createPostgresClaimStore/u);

  const files: string[] = [];
  const walk = (path: string): void => {
    for (const entry of readdirSync(path)) {
      const full = join(path, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (entry.endsWith(".ts")) files.push(full);
    }
  };
  walk(new URL("../app/api", import.meta.url).pathname);
  for (const file of files) {
    const body = readFileSync(file, "utf8");
    assert.doesNotMatch(body, /reserveFaucetClaim|\.reserve\(/u, file);
  }

  for (const name of ["service.mts", "reservation-server.mts", "durable-store.mts"]) {
    const body = source(`lib/debro-direct/faucet/${name}`);
    assert.doesNotMatch(body, /DEBRO_DIRECT_FAUCET_DATABASE_URL|postgres\(/u, name);
    assert.doesNotMatch(body, /signAndSendTransaction\(|sendTransaction\(|requestAirdrop\(|confirmTransaction\(/u, name);
  }
  const server = source("lib/debro-direct/faucet/reservation-server.mts");
  assert.match(server, /import "server-only"/u);
  assert.match(server, /!signer.*distribution-not-activated/u);
  assert.match(source("tests/debro-direct-faucet-postgres.test.mts"),
    /Refusing integration tests against a non-disposable database/u);
});
