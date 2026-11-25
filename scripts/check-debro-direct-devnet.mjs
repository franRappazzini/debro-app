/**
 * Live, read-only Devnet evidence for the isolated DeBro Direct integration.
 *
 * Never signs, sends, simulates or confirms a transaction. Safe to run manually.
 * Usage: node scripts/check-debro-direct-devnet.mjs [output.json]
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { address, createSolanaRpc } from "@debro-direct/solana-kit";
import {
  buildInitializeMakerStateInstruction,
  compileUnsignedTransaction,
  DEVNET_CONFIG,
  getMarket,
  listOpenOrders,
  prepareMakerOnboarding,
} from "@debro-direct/sdk";
import { readDevnetRpcConfig } from "../lib/debro-direct/rpc-config.mts";

const SAMPLE_MAKER = "F32MTtH3AUvN3tkC4ubCFqzzNiYUbp2vw2ZdWmJ8RRVf";
const GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";

function json(value) {
  return JSON.stringify(value, (_key, item) => typeof item === "bigint" ? item.toString() : item, 2);
}

const config = readDevnetRpcConfig();
if (!config.ok) throw new Error(`Devnet RPC configuration unavailable: ${config.reason}`);
const rpc = createSolanaRpc(config.endpoints.httpUrl);
const genesisHash = await rpc.getGenesisHash().send();
if (genesisHash !== GENESIS_HASH) throw new Error(`Unexpected genesis hash: ${genesisHash}`);

const market = await getMarket(rpc);
const orders = await listOpenOrders(rpc, { market });
const maker = address(SAMPLE_MAKER);
const onboarding = await prepareMakerOnboarding({ rpc, maker });
const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();

const action = await buildInitializeMakerStateInstruction({
  maker,
  marketAddress: DEVNET_CONFIG.marketAddress,
  programAddress: DEVNET_CONFIG.programAddress,
});
const unsigned = compileUnsignedTransaction({
  prepared: {
    instructions: [action],
    actionInstruction: action,
    setupInstructions: [],
    requiredSigners: [maker],
    details: {},
    warnings: [],
  },
  feePayer: SAMPLE_MAKER,
  recentBlockhash: latestBlockhash.blockhash,
  lastValidBlockHeight: latestBlockhash.lastValidBlockHeight,
});

const tarball = await readFile(new URL("../vendor/debro-direct-sdk-0.1.0.tgz", import.meta.url));
const report = {
  checkedAt: new Date().toISOString(),
  network: "devnet",
  rpc: "configured-from-env",
  genesisHash,
  sdkTarballSha256: createHash("sha256").update(tarball).digest("hex"),
  market: {
    address: market.address,
    programOwner: DEVNET_CONFIG.programAddress,
    baseMint: market.baseMint,
    quoteMint: market.quoteMint,
    tokenProgram: market.tokenProgram,
    baseLotSize: market.baseLotSize,
    priceTick: market.priceTick,
    decimals: [market.baseDecimals, market.quoteDecimals],
    version: market.version,
    bump: market.bump,
  },
  openOrders: orders.map((order) => ({
    address: order.address,
    side: order.side,
    price: order.price,
    lots: order.remainingBaseLots,
    lifecycle: order.lifecycle,
  })),
  sampleWallet: SAMPLE_MAKER,
  tokenAccounts: onboarding.tokenAccounts.map((account) => ({
    mint: account.mint,
    address: account.address,
    exists: account.exists,
    balance: account.balance,
  })),
  makerStatePresent: onboarding.makerState !== null,
  unsignedV0: {
    version: unsigned.version,
    byteLength: unsigned.byteLength,
    recentBlockhash: unsigned.recentBlockhash,
    lastValidBlockHeight: unsigned.lastValidBlockHeight,
    requiredSigners: unsigned.requiredSigners,
    signatureSlotsAllZero: unsigned.bytes.subarray(1, 65).every((byte) => byte === 0),
  },
};

const output = process.argv[2];
if (output) await writeFile(output, `${json(report)}\n`, "utf8");
process.stdout.write(`${json(report)}\n`);
