import { address, createSolanaRpc } from "@solana/kit";
import { setTimeout as delay } from "node:timers/promises";
import { env } from "node:process";
import { verifiedAssets } from "../lib/market-data/verified-assets.mts";
import { assertRpcNetwork, walletNetworks } from "../lib/portfolio/networks.mts";
import { parseMint, tokenPrograms } from "../lib/xstocks/catalog.mts";
import { clockAddress, nativeUsdcToRawAtoms, readMintAmountEvidence, readMintClock } from "../lib/xstocks/mint-amounts.mts";
import { u64 } from "../lib/transactions/amounts.mts";
import { createJupiterDiagnosticOrderGet } from "../lib/transactions/jupiter-quote-transport.mts";
import { diagnosticOrderExpiry, inspectJupiterDiagnosticOrder, readOrderTokenAccount, takerTokenAddress } from "../lib/transactions/jupiter-order-inspection.mts";

const authorizedTaker = "mai4UpkXtgnufcY2ttbBdbaLnxE1ySCMvFyoW7vzNft";
const network = walletNetworks.mainnet;
const assets = ["aaplx", "nvdax", "tslax", "spyx", "qqqx"].map(id => verifiedAssets.find(asset => asset.assetId === id)!);
const usdc = { mint: network.usdcMint, tokenProgram: network.usdcProgram, decimals: network.usdcDecimals };
const rpc = createSolanaRpc(network.rpcUrl);
const print = (value: unknown) => console.log(JSON.stringify(value, (_key, item) => typeof item === "bigint" ? String(item) : item));

function sanitizedObservation(raw: Record<string, unknown>) {
  const atoms = (value: unknown) => { try { return String(u64(value)); } catch { return null; } };
  const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
  const key = (value: unknown) => {
    if (typeof value !== "string") return null;
    try { return address(value); } catch { return null; }
  };
  const router = ["metis", "jupiterz", "dflow", "okx"].find(router => router === raw.router) ?? null;
  const mode = raw.mode === "ultra" || raw.mode === "manual" ? raw.mode : null;
  const error = [raw.errorMessage, raw.error].find(value => typeof value === "string" && value.length);
  const errorCategory = typeof error !== "string" ? null :
    /insufficient (?:funds|balance)|not enough (?:funds|balance)/iu.test(error) ? "insufficient funds" :
    /insufficient sol|not enough sol/iu.test(error) ? "insufficient SOL for gas" :
    /minimum.*gasless|gasless.*minimum/iu.test(error) ? "below gasless minimum" :
    /associated token account/iu.test(error) ? "associated token account unavailable" :
    /could not.*build|failed to build/iu.test(error) ? "transaction could not be built" :
    /no.*(?:routes?|quotes?) (?:found|available)|could not find.*route/iu.test(error) ? "route unavailable" :
    "other provider error";
  const platform = raw.platformFee && typeof raw.platformFee === "object" ? raw.platformFee as Record<string, unknown> : null;
  let expiry = null;
  try { if (raw.expireAt != null) expiry = new Date(diagnosticOrderExpiry(raw.expireAt, router)).toISOString(); } catch { /* discard malformed timestamp */ }
  return {
    router, mode, inputMint: key(raw.inputMint), outputMint: key(raw.outputMint),
    inAmount: atoms(raw.inAmount), outAmount: atoms(raw.outAmount), minimumOutput: atoms(raw.otherAmountThreshold),
    receivedTaker: raw.taker === authorizedTaker ? "matches" : raw.taker == null ? "omitted" : "mismatch",
    slippageBps: number(raw.slippageBps), priceImpactPercent: number(raw.priceImpact),
    transaction: raw.transaction === null ? "null" : raw.transaction === "" ? "empty" :
      typeof raw.transaction === "string" ? "packet" : raw.transaction === undefined ? "omitted" : "malformed",
    version: number(raw.transactionVersion), gasless: typeof raw.gasless === "boolean" ? raw.gasless : null,
    feeMint: key(raw.feeMint), feeBps: number(raw.feeBps),
    platformFee: platform && { mint: key(platform.feeMint), bps: number(platform.feeBps), atoms: atoms(platform.amount) },
    signatureLamports: number(raw.signatureFeeLamports), signaturePayer: key(raw.signatureFeePayer),
    priorityLamports: number(raw.prioritizationFeeLamports), priorityPayer: key(raw.prioritizationFeePayer),
    rentLamports: number(raw.rentFeeLamports), rentPayer: key(raw.rentFeePayer), maker: key(raw.maker),
    providerExpiry: expiry,
    providerExpiryEncoding: raw.expireAt == null ? null : typeof raw.expireAt === "string" && /^\d{10}$/u.test(raw.expireAt)
      ? "unix-seconds-string" : expiry ? "iso-timestamp" : "unrecognized",
    providerLastValidBlockHeight: atoms(raw.lastValidBlockHeight),
    errorCode: number(raw.errorCode), errorCategory,
  };
}

async function run(taker: string, followUp: string | undefined) {
  if (taker !== authorizedTaker || (followUp !== undefined && !["--follow-up", "--wire-recheck"].includes(followUp)) || process.argv.length > 4) throw new Error("invalid-diagnostic-wallet");
  if (!env.JUPITER_API_KEY?.trim()) throw new Error("missing-diagnostic-credentials");

  const owner = address(taker);
  const abortSignal = AbortSignal.timeout(15_000);
  const commitment = "finalized";
  const opts = { commitment, encoding: "jsonParsed" } as const;
  await assertRpcNetwork(rpc, network, abortSignal);
  const balance = await rpc.getBalance(owner, { commitment }).send({ abortSignal });
  const accounts = [];
  for (const programId of tokenPrograms) {
    const response = await rpc.getTokenAccountsByOwner(owner, { programId: address(programId) }, opts).send({ abortSignal });
    if (response.value.length > 100) throw new Error("diagnostic-account-limit");
    const entries = response.value.map(row => {
      const account = readOrderTokenAccount(row.account);
      if (account?.owner !== taker || account.program !== programId) throw new Error("unexpected-wallet-token-account");
      return { mint: account.mint, atoms: account.atoms, initialized: account.initialized };
    });
    accounts.push({ programId, slot: response.context.slot, count: entries.length, entries });
  }
  const mints = [usdc, ...assets];
  const atas = await Promise.all(mints.map(mint => takerTokenAddress(taker, mint)));
  const ataResults = await rpc.getMultipleAccounts(atas, opts).send({ abortSignal });
  if (ataResults.value.length !== mints.length) throw new Error("incomplete-wallet-ata-read");

  // Fetch the native USDC mint and its Clock at the same finalized bank for B1's exact conversion.
  const mintResults = await rpc.getMultipleAccounts([address(usdc.mint), address(clockAddress)], opts).send({ abortSignal });
  const mintTime = Date.now();
  if (!parseMint(mintResults.value[0])) throw new Error("invalid-native-usdc-mint");
  const clock = readMintClock(mintResults.value[1], mintResults.context.slot, mintTime);
  const mint = readMintAmountEvidence(mintResults.value[0], { ...usdc, cluster: network.cluster }, clock);
  const buyInputs = ["5", "10", "20", "50"].map(display => nativeUsdcToRawAtoms(display, mint, mintTime));

  const usdcTotal = accounts.flatMap(program => program.entries)
    .filter(account => account.mint === usdc.mint).reduce((sum, item) => sum + item.atoms, BigInt(0));
  print({ category: "wallet", retrievedAt: new Date().toISOString(), genesis: network.genesis, taker, solLamports: balance.value,
    balanceSlot: balance.context.slot, nativeUsdcAtoms: usdcTotal, accounts, ataSlot: ataResults.context.slot,
    atas: mints.map((mint, index) => ({ mint: mint.mint, program: mint.tokenProgram, present: ataResults.value[index] !== null })) });

  const get = createJupiterDiagnosticOrderGet(owner);
  // Twenty fixed requests, in paired order. One complete buy-side ladder, one
  // cross-asset buy size, and two representative sell directions.
  const samples = [
    ...buyInputs.map(inputAtoms => ({ asset: assets[0], input: usdc, output: assets[0], inputAtoms })),
    ...assets.slice(1).map(asset => ({ asset, input: usdc, output: asset, inputAtoms: buyInputs[2] })),
    ...[assets[0], assets[3]].map(asset => ({ asset, input: asset, output: usdc, inputAtoms: "1000000" })),
  ];
  for (const [index, { asset, input, output, inputAtoms }] of samples.entries()) {
    const request = { inputMint: input.mint, outputMint: output.mint, inputAtoms };
    if (followUp === "--wire-recheck" && index !== 1 && index !== 9) continue;
    if (followUp === "--follow-up" && (index === 0 || index === 2 || index === 3)) continue;
    const takerOnly = followUp === "--wire-recheck" || (followUp === "--follow-up" && (index === 1 || index === 4));
    for (const withTaker of takerOnly ? [true] : [false, true]) {
      await delay(1_200);
      const response = await get(request, withTaker);
      const observedAt = Date.now();
      const base = { category: withTaker ? "taker-order" : "indicative", asset: asset.symbol, ...request,
        observedAt: new Date(observedAt).toISOString(), status: "status" in response ? response.status : null };
      if (response.kind !== "response" || !response.body || typeof response.body !== "object" || Array.isArray(response.body)) {
        print({ ...base, outcome: response.kind });
        if (response.kind === "rate-limited") return;
        continue;
      }
      const raw = response.body as Record<string, unknown>;
      const reported = sanitizedObservation(raw);
      // Any bytes returned without a taker still enter structural inspection,
      // which will reject inconsistent taker metadata.
      const inspection = reported.transaction === "packet" ? await inspectJupiterDiagnosticOrder({
        rpc, raw, request, taker, input, output, observedAt,
      }) : null;
      print({ ...base, reported, inspection });
    }
  }
}

try {
  await run(process.argv[2], process.argv[3]);
} catch {
  // RPC and fetch exceptions can contain request details.
  console.error("Jupiter diagnostic stopped before completion. Check the explicit wallet argument, local credentials, and Mainnet RPC availability.");
  process.exitCode = 1;
}
