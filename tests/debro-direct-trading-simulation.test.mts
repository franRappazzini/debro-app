import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import { address, createSolanaRpcFromTransport, type RpcTransport } from "@debro-direct/solana-kit";
import { buildInitializeMakerStateInstruction, compileUnsignedTransaction } from "@debro-direct/sdk";
import { resolve as resolveServerOnly } from "./fixtures/server-only-loader.mjs";
import { fixtureBlockhash, fixtureMaker } from "./fixtures/debro-direct.mts";

registerHooks({ resolve: resolveServerOnly });
const {
  simulateTrade, TradeSimulationError,
} = await import("../lib/debro-direct/trading-chain.mts");
type PreparedTrade = import("../lib/debro-direct/trading-chain.mts").PreparedTrade;

const wallet = address(fixtureMaker);

async function fixture(height = 100, valid = true, error: unknown = null) {
  const ix = await buildInitializeMakerStateInstruction({ maker: wallet });
  const wire = compileUnsignedTransaction({
    prepared: { instructions: [ix], actionInstruction: ix, setupInstructions: [],
      requiredSigners: [wallet], details: {}, warnings: [] },
    feePayer: String(wallet), recentBlockhash: fixtureBlockhash, lastValidBlockHeight: 100,
  });
  const unsigned = Buffer.from(wire.bytes).toString("base64");
  const keys = wire.bytes.length;
  const calls: string[] = [];
  const rpc = createSolanaRpcFromTransport(async <TResponse,>({ payload }: Parameters<RpcTransport>[0]) => {
    const { method } = payload as { method: string };
    calls.push(method);
    let result: unknown;
    switch (method) {
      case "simulateTransaction":
        result = {
          context: { slot: 11 },
          value: {
            err: error, logs: [],
            accounts: [], fee: BigInt(5_000), loadedAccountsDataSize: BigInt(keys),
          },
        };
        break;
      case "getBlockHeight": result = height; break;
      case "isBlockhashValid": result = { context: { slot: 11 }, value: valid }; break;
      default: throw new Error(`Unexpected fixture RPC method: ${method}`);
    }
    return { jsonrpc: "2.0", id: (payload as { id: string }).id, result } as TResponse;
  });
  const compiled = await import("../lib/debro-direct/trading-wire.mts");
  const { message } = compiled.parseUnsignedTrade(unsigned, String(wallet));
  const accounts = message.staticAccounts;
  const pre = accounts.map(() => BigInt(10_000));
  const post = [...pre];
  post[0] -= BigInt(5_000);
  const prepared: PreparedTrade = {
    unsigned,
    blockhash: fixtureBlockhash,
    lastValidBlockHeight: "100",
    review: { wallet: String(wallet), maker: String(wallet), intent: { operation: "setup" }, setupAccounts: 0,
      order: null, baseAtoms: null, quoteAtoms: null, refundAtoms: null, refundMint: null, makerState: null,
      fee: "5000", rent: "0", sol: "100000" },
    effects: { created: [], transfers: [] },
  };
  const success = {
    context: { slot: 11 },
    value: { err: null, logs: [], accounts: [], fee: BigInt(5_000), loadedAccountsDataSize: BigInt(keys),
      preBalances: pre, postBalances: post, preTokenBalances: [], postTokenBalances: [] },
  };
  return { rpc, calls, prepared, success };
}

async function captureWarnings<T>(run: () => Promise<T>) {
  const original = console.warn;
  const lines: Record<string, unknown>[] = [];
  console.warn = (...args: unknown[]) => {
    try {
      const parsed = JSON.parse(args.map(String).join(" ")) as Record<string, unknown>;
      if (parsed.event === "debro_direct_trade_simulation") lines.push(parsed);
    } catch { /* unrelated warning */ }
  };
  try {
    return { value: await run(), lines };
  } finally {
    console.warn = original;
  }
}

test("a successful authorization simulation resolves without a diagnostic line", async () => {
  const f = await fixture();
  // Override the simulation response with full balance effects for the success path.
  const rpc = createSolanaRpcFromTransport(async <TResponse,>({ payload }: Parameters<RpcTransport>[0]) => {
    const { method, id } = payload as { method: string; id: string };
    if (method === "simulateTransaction") {
      return { jsonrpc: "2.0", id, result: f.success } as TResponse;
    }
    if (method === "getBlockHeight") return { jsonrpc: "2.0", id, result: 100 } as TResponse;
    if (method === "isBlockhashValid") {
      return { jsonrpc: "2.0", id, result: { context: { slot: 11 }, value: true } } as TResponse;
    }
    throw new Error(`Unexpected fixture RPC method: ${method}`);
  });
  const { lines } = await captureWarnings(() => simulateTrade(rpc, BigInt(10), f.prepared, "authorize"));
  assert.deepEqual(lines, []);
});

test("prepare and authorize stages emit safe diagnostics for an expired blockhash", async () => {
  for (const stage of ["prepare", "authorize"] as const) {
    const f = await fixture(251, false, "BlockhashNotFound");
    const { value, lines } = await captureWarnings(() => assert.rejects(
      simulateTrade(f.rpc, BigInt(10), f.prepared, stage),
      (error: unknown) => error instanceof TradeSimulationError && error.code === "blockhash-expired",
    ));
    assert.equal(value, undefined);
    assert.equal(lines.length, 1);
    const line = lines[0]!;
    assert.equal(line.stage, stage);
    assert.equal(line.code, "blockhash-expired");
    assert.equal(line.blockhash, fixtureBlockhash);
    assert.equal(line.lastValidBlockHeight, "100");
    assert.equal(line.observedBlockHeight, "251");
    assert.equal(line.blockhashValid, false);
    assert.doesNotMatch(JSON.stringify(line), new RegExp(`${fixtureMaker}|stored unsigned|authorization`, "u"));
    assert.deepEqual(f.calls.filter(call => call === "simulateTransaction").length, 1);
  }
});

test("a program rejection emits only a bounded instruction index and custom code", async () => {
  const f = await fixture(100, true, { InstructionError: [0, { Custom: 1 }] });
  const { value, lines } = await captureWarnings(() => assert.rejects(
    simulateTrade(f.rpc, BigInt(10), f.prepared, "authorize"),
    (error: unknown) => error instanceof TradeSimulationError && error.code === "simulation-instruction-error",
  ));
  assert.equal(value, undefined);
  assert.equal(lines[0]!.code, "simulation-instruction-error");
  assert.equal(lines[0]!.instructionIndex, 0);
  assert.equal(lines[0]!.customError, 1);
  assert.equal(lines[0]!.blockhashValid, true);
});

test("expiry evidence cannot reclassify an instruction error or a live blockhash", async () => {
  const f = await fixture(101, false, { InstructionError: [0, { Custom: 7 }] });
  await assert.rejects(simulateTrade(f.rpc, BigInt(10), f.prepared, "submit"),
    (error: unknown) => error instanceof TradeSimulationError && error.code === "simulation-instruction-error");
  const equal = await fixture(100, false, "BlockhashNotFound");
  await assert.rejects(simulateTrade(equal.rpc, BigInt(10), equal.prepared, "submit"),
    (error: unknown) => error instanceof TradeSimulationError && error.code === "blockhash-unavailable");
});

test("successful simulation with missing effect evidence is a distinct fail-closed outcome", async () => {
  const f = await fixture();
  const { lines } = await captureWarnings(() => assert.rejects(
    simulateTrade(f.rpc, BigInt(10), f.prepared, "prepare"),
    { message: "simulation-effects-mismatch" },
  ));
  assert.equal(lines[0]!.code, "simulation-effects-mismatch");
});
