import test from "node:test";
import assert from "node:assert/strict";
import { handleTransfer } from "../lib/transactions/transfer-http.mts";
import { assertTransferableMint } from "../lib/transactions/transfer-preparation.mts";
import { associatedTokenAddress } from "../lib/transactions/transfer-pipeline.mts";
import { decodeV0Transaction, resolveV0Transaction } from "../lib/transactions/wire.mts";
import type { Portfolio } from "../lib/portfolio/holdings.mts";

const wallet = "SysvarC1ock11111111111111111111111111111111";
const destination = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const usdcMint = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const usdcProgram = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const blockhashValue = "GfVcyD5fWFJ6hRm8bsy7CoVPsLSoJhtJKRJYk8T2VVFN";
const sourceAta = await associatedTokenAddress(wallet, usdcMint, usdcProgram);
const destinationAta = await associatedAddress();

async function associatedAddress() {
  // Same derivation the server uses for the recipient's token account.
  return associatedTokenAddress(destination, usdcMint, usdcProgram);
}

const portfolio: Portfolio = {
  cluster: "mainnet", walletCount: 1, positions: [], status: "fresh", fundsStatus: "fresh", positionsStatus: "fresh",
  fetchedAt: 1, walletBalances: [{ address: wallet, solLamports: "1500000000", usdcTotalAtoms: "2500000", usdcAvailableAtoms: "2500000" }],
  tokenAccounts: [{ address: sourceAta, owner: wallet, mint: usdcMint, program: usdcProgram, decimals: 6,
    atoms: "2500000", state: "initialized", isAta: true }],
};

type StatusFixture = { slot: bigint; err: unknown; confirmationStatus: string } | null;
function runtime({ authorize = true, held = false, simulationError = null as unknown,
  status = { slot: BigInt(10), err: null as unknown, confirmationStatus: "confirmed" } as StatusFixture,
  blockhashValid = true, solBalance = BigInt(1500000000), blockHeight = BigInt(0) }: { authorize?: boolean; held?: boolean;
  simulationError?: unknown; status?: StatusFixture; blockhashValid?: boolean; solBalance?: bigint; blockHeight?: bigint } = {}) {
  const statusValue = status === null ? undefined : status;
  const rpc = {
    getAccountInfo: (key: string) => ({ send: async () => ({ context: { slot: BigInt(1) }, value: key === destinationAta ? null
      : key === sourceAta ? { data: { parsed: { info: {} }, space: 165, program: "spl-token" }, owner: usdcProgram, executable: false, lamports: BigInt(2039280) }
      : null }) }),
    getLatestBlockhash: () => ({ send: async () => ({ context: { slot: BigInt(50) },
      value: { blockhash: blockhashValue, lastValidBlockHeight: BigInt(100) } }) }),
    getFeeForMessage: () => ({ send: async () => ({ value: BigInt(5000) }) }),
    getBalance: () => ({ send: async () => ({ value: solBalance }) }),
    getMinimumBalanceForRentExemption: () => ({ send: async () => BigInt(2039280) }),
    simulateTransaction: () => ({ send: async () => ({ value: { err: simulationError, logs: ["private log text"] } }) }),
    getSignatureStatuses: () => ({ send: async () => ({ value: [statusValue] }) }),
    isBlockhashValid: () => ({ send: async () => ({ value: blockhashValid }) }),
    getBlockHeight: () => ({ send: async () => blockHeight }),
    getSignaturesForAddress: () => ({ send: async () => [] }),
  };
  return { rpc, authorize: async (_token: string, selected: string) => {
    if (!authorize) throw new Error("private provider detail");
    return { userId: "fixture-user", sessionId: "fixture-session", expiresAt: Number.MAX_SAFE_INTEGER, selectedWallet: selected };
  }, hasHeldReservations: async () => held, readPortfolio: async () => portfolio };
}

async function send(body: unknown, { token = "valid", runtimeValue = runtime(), allow, runtimeThrows = false }: {
  token?: string | null; runtimeValue?: ReturnType<typeof runtime>; allow?: (userId: string) => boolean;
  runtimeThrows?: boolean;
} = {}) {
  const payload = JSON.stringify(body);
  const request = new Request("http://localhost/api/trading/transfer", { method: "POST",
    headers: { "sec-fetch-site": "same-origin", "content-type": "application/json", "content-length": String(payload.length) }, body: payload });
  const response = await handleTransfer(request, token ?? undefined, async () => {
    if (runtimeThrows) throw new Error("private runtime detail");
    return runtimeValue as never;
  }, allow);
  return { response, body: await response.json() as Record<string, unknown> };
}

const prepare = { action: "prepare", wallet, assetKey: "usdc", amount: "1", destination };

test("prepare builds an exact v0 packet for the verified source and destination", async () => {
  const { response, body } = await send(prepare);
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /private.*no-store/u);
  const transfer = body.transfer as Record<string, unknown>;
  assert.equal(transfer.wallet, wallet);
  assert.equal(transfer.rawAtoms, "1000000");
  assert.equal(transfer.destinationAta, destinationAta);
  assert.equal(transfer.createDestinationAta, true);
  assert.equal(transfer.feeLamports, "5000");
  assert.match(transfer.messageCommitment as string, /^[0-9a-f]{64}$/u);
  const wire = await resolveV0Transaction(decodeV0Transaction(transfer.transaction as string));
  assert.equal(wire.feePayer, wallet);
  assert.deepEqual(wire.signers, [wallet]);
  assert.deepEqual(wire.instructions.map(instruction => instruction.program),
    ["ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL", usdcProgram]);
  const transferInstruction = wire.instructions[1];
  assert.deepEqual(transferInstruction.accounts.map(account => account.address), [sourceAta, usdcMint, destinationAta, wallet]);
  // transfer_checked discriminator 12, amount 1000000 LE, decimals 6.
  assert.deepEqual([...transferInstruction.data!], [12, 0x40, 0x42, 0x0f, 0, 0, 0, 0, 0, 6]);
});

test("prepare rejects unauthorized, malformed and self transfers without provider detail", async () => {
  const unauthorized = await send(prepare, { runtimeValue: runtime({ authorize: false }) });
  assert.equal(unauthorized.response.status, 401);
  assert.deepEqual(unauthorized.body, { error: "unauthorized" });
  assert.equal((await send(prepare, { token: null })).response.status, 401);
  for (const [body, expected] of [
    [{ ...prepare, wallet: "bad" }, 400],
    [{ ...prepare, destination: wallet }, 400],
    [{ ...prepare, amount: "0" }, 422],
    [{ ...prepare, amount: "3" }, 422],
    [{ ...prepare, assetKey: "unknown" }, 422],
  ] as const) {
    const result = await send(body);
    assert.equal(result.response.status, expected, JSON.stringify(body));
    assert.equal(JSON.stringify(result.body).includes("private"), false);
  }
});

test("reservations, simulation failures and rate limits stay closed codes", async () => {
  assert.deepEqual((await send(prepare, { runtimeValue: runtime({ held: true }) })).body, { error: "busy" });
  assert.deepEqual((await send(prepare, { runtimeValue: runtime({ solBalance: BigInt(100) }) })).body,
    { error: "insufficient_lamports" });
  assert.deepEqual((await send(prepare, { runtimeValue: runtime({ simulationError: { InstructionError: [0, "Custom"] } }) })).body,
    { error: "simulation_failed" });
  const limited = await send(prepare, { allow: () => false });
  assert.equal(limited.response.status, 429);
  assert.equal(limited.response.headers.get("retry-after"), "60");
  assert.deepEqual(limited.body, { error: "rate_limited" });
});

test("status reports confirmed success, execution failure, pending and expiry", async () => {
  const signature = "5".repeat(88);
  const succeeded = await send({ action: "status", wallet, signature });
  assert.equal(succeeded.body.status, "succeeded");
  assert.equal(succeeded.body.finalized, false);
  const failed = await send({ action: "status", wallet, signature },
    { runtimeValue: runtime({ status: { slot: BigInt(10), err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" } }) });
  assert.deepEqual(failed.body, { status: "failed", signature, slot: "10" });
  const pending = await send({ action: "status", wallet, signature }, { runtimeValue: runtime({ status: null }) });
  assert.deepEqual(pending.body, { status: "pending", signature });
  // An invalid blockhash alone is not proof: finalization must pass the last
  // valid block height before absence is reported as expired.
  const unproven = await send({ action: "status", wallet, signature, blockhash: blockhashValue, lastValidBlockHeight: "100" },
    { runtimeValue: runtime({ status: null, blockhashValid: false, blockHeight: BigInt(100) }) });
  assert.deepEqual(unproven.body, { status: "pending", signature });
  const expired = await send({ action: "status", wallet, signature, blockhash: blockhashValue, lastValidBlockHeight: "100" },
    { runtimeValue: runtime({ status: null, blockhashValid: false, blockHeight: BigInt(101) }) });
  assert.deepEqual(expired.body, { status: "expired", signature });
});

test("status validates its exact request shape", async () => {
  for (const body of [{ action: "status", wallet }, { action: "status", wallet, signature: "short" },
    { action: "status", wallet, signature: "5".repeat(88), blockhash: "bad!" }]) {
    assert.equal((await send(body)).response.status, 400, JSON.stringify(body));
  }
});

test("history reconciliation only declares expiry after finalization passes expiry", async () => {
  const prepared = (await send(prepare)).body.transfer as Record<string, unknown>;
  const reconcile = { action: "reconcile", wallet, transaction: prepared.transaction,
    firstSlot: prepared.firstSlot, lastValidBlockHeight: prepared.lastValidBlockHeight };
  // An invalid blockhash alone is not proof: a processed packet may still confirm.
  const unproven = await send(reconcile, { runtimeValue: runtime({ blockhashValid: false, blockHeight: BigInt(100) }) });
  assert.deepEqual(unproven.body, { scanned: true, expired: false });
  const expired = await send(reconcile, { runtimeValue: runtime({ blockhashValid: false, blockHeight: BigInt(101) }) });
  assert.deepEqual(expired.body, { scanned: true, expired: true });
});

test("a runtime load failure is a closed unavailable response", async () => {
  const { response, body } = await send(prepare, { runtimeThrows: true });
  assert.equal(response.status, 503);
  assert.deepEqual(body, { error: "unavailable" });
});

test("prepare builds a native SOL packet without an ATA create", async () => {
  const { body } = await send({ action: "prepare", wallet, assetKey: "sol", amount: "0.5", destination });
  const transfer = body.transfer as Record<string, unknown>;
  assert.equal(transfer.createDestinationAta, false);
  assert.equal(transfer.rentLamports, "0");
  assert.equal(transfer.rawAtoms, "500000000");
  const wire = await resolveV0Transaction(decodeV0Transaction(transfer.transaction as string));
  assert.deepEqual(wire.instructions.map(instruction => instruction.program), ["11111111111111111111111111111111"]);
  assert.deepEqual(wire.instructions[0].accounts.map(account => account.address), [wallet, destination]);
});

test("the verified xStock extension set is transferable while effect-changing extensions are not", () => {
  const mintAccount = (extensions: unknown[]) => ({ data: { parsed: { info: { extensions } }, program: "spl-token-2022" } });
  // The actual Mainnet AAPLx mint extension list (read-only RPC evidence).
  assert.doesNotThrow(() => assertTransferableMint(mintAccount([
    { extension: "metadataPointer", state: { metadataAddress: usdcMint } },
    { extension: "permanentDelegate", state: { delegate: destination } },
    { extension: "defaultAccountState", state: { accountState: "initialized" } },
    { extension: "scaledUiAmountConfig", state: { multiplier: "1.003" } },
    { extension: "pausableConfig", state: { paused: false } },
    { extension: "confidentialTransferMint", state: {} },
    { extension: "transferHook", state: { programId: null } },
    { extension: "tokenMetadata", state: {} },
  ])));
  for (const extensions of [
    [{ extension: "transferHook", state: { programId: usdcProgram } }],
    [{ extension: "transferFeeConfig", state: {} }],
    [{ extension: "pausableConfig", state: { paused: true } }],
    [{ extension: "defaultAccountState", state: { accountState: "frozen" } }],
  ]) assert.throws(() => assertTransferableMint(mintAccount(extensions)), { message: "unsupported_extension" });
});

test("submit rejects an unsigned or mismatched packet before broadcast", async () => {
  const unsigned = (await send(prepare)).body.transfer as Record<string, unknown>;
  const result = await send({ action: "submit", wallet, assetKey: "usdc", amount: "1", destination,
    signedTransaction: unsigned.transaction });
  assert.equal(result.response.status, 422);
  assert.deepEqual(result.body, { error: "missing_signature" });
});
