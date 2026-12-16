import { address, createSolanaRpc } from "@solana/kit";
import { existsSync } from "node:fs";
import { loadEnvFile } from "node:process";
import { parseArgs } from "node:util";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../lib/portfolio/networks.mts";
import { createJupiterDiagnosticOrderGet, createJupiterQuoteTransport } from "../lib/transactions/jupiter-quote-transport.mts";
import { jupiterReadAllowed } from "../lib/transactions/jupiter-preview-policy.mts";
import { inspectJupiterDiagnosticOrder, readOrderTokenAccount, takerTokenAddress } from "../lib/transactions/jupiter-order-inspection.mts";

// Read-only: never signs or submits a packet. Amounts are raw input atoms.
if (existsSync(".env.local")) loadEnvFile(".env.local");
const network = walletNetworks.mainnet;
const routers = ["metis", "jupiterz", "dflow", "okx"] as const;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
async function run() {
  if (!jupiterReadAllowed(process.env)) throw new Error("jupiter-runtime-unverified");
  const { values } = parseArgs({ options: { wallet: { type: "string" }, asset: { type: "string" },
    direction: { type: "string", default: "buy" }, amount: { type: "string" }, router: { type: "string" } } });
  const asset = values.asset ? verifiedAssets.find(item => item.assetId === values.asset || item.symbol.toLowerCase() === values.asset?.toLowerCase()) : verifiedAssets[0];
  if (!asset || !["buy", "sell"].includes(values.direction!) || values.router && !routers.some(router => router === values.router) ||
      values.amount && !/^[1-9]\d*$/u.test(values.amount)) throw new Error("invalid-arguments");
  const wallet = values.wallet ? address(values.wallet) : undefined;
  const input = values.direction === "buy" ? usdc : asset;
  const output = values.direction === "buy" ? asset : usdc;
  const rpc = createSolanaRpc(process.env.DEBRO_CANARY_RPC_URL || network.rpcUrl);
  const apiKey = () => process.env.DEBRO_CANARY_JUPITER_API_KEY || process.env.JUPITER_API_KEY;
  let amount = values.amount;
  if (wallet) {
    const signal = AbortSignal.timeout(15_000);
    await assertRpcNetwork(rpc, network, signal);
    const accountAddress = await takerTokenAddress(wallet, input);
    const response = await rpc.getMultipleAccounts([accountAddress], { commitment: "finalized", encoding: "jsonParsed" }).send({ abortSignal: signal });
    const account = readOrderTokenAccount(response.value[0]);
    if (account && (account.owner !== wallet || account.mint !== input.mint || account.program !== input.tokenProgram ||
        !account.initialized || account.delegated || account.unsupportedExtensions)) throw new Error("invalid-wallet-account");
    const available = account?.atoms ?? BigInt(0);
    amount ??= String(available);
    if (available === BigInt(0) || BigInt(amount) > available) {
      console.log(JSON.stringify({ asset: asset.assetId, direction: values.direction, outcome: "insufficient-balance" }));
      return;
    }
  }
  if (!amount || amount === "0") throw new Error("amount-required");
  const request = { inputMint: input.mint, outputMint: output.mint, inputAtoms: amount };
  const options = values.router ? { excludeRouters: routers.filter(router => router !== values.router) } : undefined;
  const started = Date.now();
  const result = wallet
    ? await createJupiterDiagnosticOrderGet(wallet, { apiKey })(request, true, options)
    : await createJupiterQuoteTransport({ apiKey })(request, undefined, false, options);
  const raw = result.kind === "response" && result.body && typeof result.body === "object" && !Array.isArray(result.body)
    ? result.body as Record<string, unknown> : null;
  const observation: Record<string, unknown> = { asset: asset.assetId, direction: values.direction, mode: wallet ? "executable" : "indicative",
    requestedRouter: values.router ?? "default", outcome: result.kind, httpStatus: "status" in result ? result.status : null,
    router: routers.find(router => router === raw?.router) ?? null, durationMs: Date.now() - started,
    feeSide: raw?.feeMint === input.mint ? "input" : raw?.feeMint === output.mint ? "output" : null,
    errorCode: typeof raw?.errorCode === "number" ? raw.errorCode : null };
  if (wallet && raw && typeof raw.transaction === "string" && raw.transaction) {
    const inspectionStarted = Date.now();
    const inspected = await inspectJupiterDiagnosticOrder({ rpc, simulationRpc: rpc, managedRpc: rpc, planning: true,
      raw, request, taker: wallet, input, output, observedAt: Date.now() });
    const simulation = ("managedSimulation" in inspected ? inspected.managedSimulation : undefined) ??
      ("simulation" in inspected ? inspected.simulation : undefined);
    const effects = simulation && "effects" in simulation ? simulation.effects : undefined;
    observation.simulation = simulation ? { status: simulation.status,
      ...("phase" in simulation ? { phase: simulation.phase } : {}),
      ...("reason" in simulation ? { reason: simulation.reason } : {}),
      ...(effects && "effectiveMinimumOutputAtoms" in effects ? { effectiveMinimumOutputAtoms: effects.effectiveMinimumOutputAtoms } : {}),
      ...(effects && "outputCreditAtoms" in effects ? { outputCreditAtoms: effects.outputCreditAtoms } : {}),
      ...(effects && "inputDebitAtoms" in effects ? { inputDebitAtoms: effects.inputDebitAtoms } : {}),
      ...(effects && "feeLamports" in effects ? { feeLamports: effects.feeLamports } : {}),
      ...(effects && "platformFeeAtoms" in effects ? { platformFeeAtoms: effects.platformFeeAtoms } : {}),
    } : null;
    observation.inspection = { status: inspected.status, ...( "phase" in inspected ? { phase: inspected.phase } : {}),
      ...( "reason" in inspected ? { reason: inspected.reason } : {}),
      ...( "simulation" in inspected && inspected.simulation ? { simulationStatus: inspected.simulation.status } : {}),
      ...( "managedSimulation" in inspected && inspected.managedSimulation ? { simulationStatus: inspected.managedSimulation.status } : {}),
      durationMs: Date.now() - inspectionStarted };
  }
  console.log(JSON.stringify(observation));
}
try { await run(); } catch {
  // Provider exceptions can contain credentials, addresses or packet data.
  console.error("Diagnostic unavailable. Check the authorized runtime, arguments, credentials and Mainnet RPC; indicative mode requires --amount in raw atoms.");
  process.exitCode = 1;
}
