import { address, createSolanaRpc } from "@solana/kit";
import { env } from "node:process";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../lib/portfolio/networks.mts";
import { createJupiterDiagnosticOrderGet } from "../lib/transactions/jupiter-quote-transport.mts";
import { inspectJupiterDiagnosticOrder, readOrderTokenAccount, takerTokenAddress } from "../lib/transactions/jupiter-order-inspection.mts";

// This wallet is the Owner-approved read-only diagnostic scope. No signing or
// dispatch is performed. Balances and packet bytes never enter the output.
const authorizedWallet = "mai4UpkXtgnufcY2ttbBdbaLnxE1ySCMvFyoW7vzNft";
const network = walletNetworks.mainnet;
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
const assets = ["aaplx", "nvdax", "tslax", "spyx", "qqqx"].map(id => verifiedAssets.find(asset => asset.assetId === id)!);
const rpc = createSolanaRpc(network.rpcUrl);

async function run(wallet: string, requestedRouter?: string) {
  const routers = ["metis", "jupiterz", "dflow", "okx"] as const;
  if (wallet !== authorizedWallet || process.argv.length > 4 ||
      (requestedRouter !== undefined && !routers.some(router => router === requestedRouter))) throw new Error("invalid-diagnostic-arguments");
  if (!env.JUPITER_API_KEY?.trim()) throw new Error("missing-diagnostic-credentials");
  const signal = AbortSignal.timeout(15_000);
  await assertRpcNetwork(rpc, network, signal);
  const mints = [usdc, ...assets];
  const accounts = await Promise.all(mints.map(mint => takerTokenAddress(wallet, mint)));
  const response = await rpc.getMultipleAccounts(accounts, { commitment: "finalized", encoding: "jsonParsed" }).send({ abortSignal: signal });
  if (response.value.length !== mints.length) throw new Error("incomplete-wallet-accounts");
  const amounts = response.value.map((value, index) => {
    const account = readOrderTokenAccount(value);
    if (account && (account.owner !== wallet || account.mint !== mints[index].mint ||
      account.program !== mints[index].tokenProgram || !account.initialized || account.delegated || account.unsupportedExtensions)) {
      throw new Error("invalid-wallet-account");
    }
    return account?.atoms ?? BigInt(0);
  });
  const get = createJupiterDiagnosticOrderGet(wallet);
  for (const [index, asset] of assets.entries()) {
    for (const direction of ["buy", "sell"] as const) {
      const input = direction === "buy" ? usdc : asset;
      const output = direction === "buy" ? asset : usdc;
      const available = direction === "buy" ? amounts[0] : amounts[index + 1];
      // Probe a representative amount even when unfunded; report the actual
      // balance sufficiency without publishing account balances.
      const amount = direction === "buy" ? BigInt(5_000_000) : BigInt(1_000_000);
      const request = { inputMint: input.mint, outputMint: output.mint, inputAtoms: String(amount) };
      const options = requestedRouter ? { excludeRouters: routers.filter(router => router !== requestedRouter) } : undefined;
      const result = await get(request, true, options);
      const raw = result.kind === "response" && result.body && typeof result.body === "object" && !Array.isArray(result.body)
        ? result.body as Record<string, unknown> : null;
      const feeSide = (value: unknown) => value === request.inputMint ? "input" : value === request.outputMint ? "output" : value == null ? null : "other";
      const platform = raw?.platformFee && typeof raw.platformFee === "object" && !Array.isArray(raw.platformFee)
        ? raw.platformFee as Record<string, unknown> : null;
      const observation: Record<string, unknown> = { asset: asset.assetId, direction, requestedRouter: requestedRouter ?? "default", balanceSufficient: available >= amount,
        outcome: result.kind, httpStatus: "status" in result ? result.status : null,
        router: ["metis", "jupiterz", "dflow", "okx"].includes(String(raw?.router)) ? raw?.router : null,
        transaction: typeof raw?.transaction === "string" && raw.transaction.length > 0 ? "unsigned-packet" : "unavailable",
        gasless: typeof raw?.gasless === "boolean" ? raw.gasless : null, feeSide: feeSide(raw?.feeMint),
        feeBps: typeof raw?.feeBps === "number" ? raw.feeBps : null,
        platformFee: platform ? { side: feeSide(platform.feeMint), bps: typeof platform.feeBps === "number" ? platform.feeBps : null } : null,
        errorCode: typeof raw?.errorCode === "number" ? raw.errorCode : null };
      if (raw && typeof raw.transaction === "string" && raw.transaction.length) {
        const inspected = await inspectJupiterDiagnosticOrder({ rpc, raw, request, taker: wallet, input, output, observedAt: Date.now() });
        observation.inspection = { status: inspected.status, ...( "phase" in inspected ? { phase: inspected.phase } : {}),
          ...( "reason" in inspected ? { reason: inspected.reason } : {}),
          ...( "messageCommitment" in inspected ? { messageCommitment: inspected.messageCommitment } : {}) };
      }
      console.log(JSON.stringify(observation));
    }
  }
}

try {
  await run(address(process.argv[2]), process.argv[3]);
} catch {
  // RPC exceptions can contain request details or credentials.
  console.error("Jupiter diagnostic stopped; verify the authorized wallet, credentials and Mainnet RPC availability.");
  process.exitCode = 1;
}
