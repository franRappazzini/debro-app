import { createHash, createPrivateKey, createPublicKey, sign } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres, { type Sql } from "postgres";
import {
  address, getAddressEncoder, getBase58Decoder, getCompiledTransactionMessageEncoder, type Address,
} from "@solana/kit";
import { investmentAsset, type CanaryBalance, type GeneralCanaryOrder } from "../../lib/transactions/mainnet-canary.mts";
import { investmentTerms } from "../../lib/transactions/investment-execution-policy.mts";
import { walletNetworks } from "../../lib/portfolio/networks.mts";
import { canonicalDigest, digest } from "../../lib/transactions/reconciliation.mts";

/**
 * Shared, offline fixtures for the focused financial regression files.
 * Every file creates its own disposable database on the ephemeral cluster;
 * no environment connection string or .env.local value is read.
 */
export const appId = "financial-regression";
export const now = Date.parse("2026-12-02T12:00:00Z");
export const migrations = [
  "0001_transaction_journal", "0002_offline_investment_lifecycle", "0003_mainnet_readiness",
  "0004_canary_investment_lifecycle", "0005_general_canary_execution", "0006_replace_unsubmitted_continuations",
  "0007_jupiter_main_quota", "0008_canary_consent_provenance", "0011_jupiter_managed_orders",
] as const;

const canaryAsset = investmentAsset("aaplx")!;
const base58 = getBase58Decoder();

export function key(byte: number): Address {
  return address(base58.decode(new Uint8Array(32).fill(byte)));
}

export function fixtureKey(byte: number) {
  return createPrivateKey({ key: Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, byte),
  ]), format: "der", type: "pkcs8" });
}

export function fixtureAddress(byte: number): Address {
  return address(base58.decode(createPublicKey(fixtureKey(byte)).export({ type: "spki", format: "der" }).subarray(-32)));
}

export function signatureFor(message: Uint8Array, byte: number) {
  return base58.decode(sign(null, message, fixtureKey(byte)));
}

export function makePacket(signers: readonly Address[], lifetimeToken = key(6)) {
  const message = {
    version: 0 as const,
    header: { numSignerAccounts: signers.length, numReadonlySignerAccounts: 0, numReadonlyNonSignerAccounts: 0 },
    staticAccounts: [...signers], lifetimeToken, instructions: [],
  };
  const messageBytes = Buffer.from(getCompiledTransactionMessageEncoder().encode(message));
  const packet = Buffer.concat([Buffer.of(signers.length), Buffer.alloc(64 * signers.length), messageBytes]);
  return { packet: packet.toString("base64"), messageBytes,
    messageCommitment: createHash("sha256").update(messageBytes).digest("hex") };
}

export function fixtureOrder(input: {
  wallet: Address; sessionId?: string; userId?: string; spendAccount: Address;
  packet: string; messageCommitment: string; providerRequestId?: string; expiresAt?: number; clock?: number;
}) {
  const clock = input.clock ?? now;
  const expiresAt = input.expiresAt ?? clock + 30_000;
  const evidence = {
    environment: "gecko-mainnet" as const, network: "mainnet" as const,
    userId: input.userId ?? "financial-owner", sessionId: input.sessionId ?? "financial-session",
    wallet: input.wallet, slot: "200", observedAt: clock, expiresAt: clock + 60_000,
  };
  const effects = { balanceEffectCommitment: canonicalDigest("fixture-balance-effects"),
    cpiCommitment: canonicalDigest("fixture-cpi"), feeLamports: "5000" };
  const requestId = input.providerRequestId ?? "financial-request";
  const settlement = { ...effects, transfer: {} };
  const order = {
    evidence, expiresAt, direction: "buy", assetId: "aaplx", inputAtoms: "1000000",
    outputAtoms: "286420", minimumOutputAtoms: "286420",
    display: { input: "1", output: "0.00286420", minimum: "0.00286420", orderPrice: "349.14",
      tradingRate: "0.001", additionalFees: "0", totalSettlement: "1" },
    orderCosts: { signature: { payer: "market-maker", lamports: "5000" },
      priority: { payer: "market-maker", lamports: "159" }, rent: { payer: "market-maker", lamports: "1559560" } },
    slippageBps: 0, priceImpactPercent: 0,
    terms: { network: "mainnet" as const, direction: "buy" as const, assetMint: canaryAsset.mint,
      assetDecimals: canaryAsset.decimals, inputAtoms: "1000000", expectedOutputAtoms: "286420",
      minimumOutputAtoms: "286420", quantityScale: { numerator: "1", denominator: "1" },
      effectivePrice: { numerator: "1", denominator: "1" },
      costs: { tradingRateBps: 1, userPayableAdditionalLamports: "0" } },
    spendAccount: input.spendAccount, providerRequestId: requestId,
    transaction: input.packet,
    inspection: { messageCommitment: input.messageCommitment, blockhashSlot: "200",
      providerLastValidBlockHeight: null, settlement },
    execution: {
      leg: { kind: "direct", totalBudgetAtoms: "1000000" },
      verified: {
        candidate: { profile: "jupiterz-investment-v0", verification: "simulated", returnedSlippageBps: 0,
          inputMint: walletNetworks.mainnet.usdcMint, outputMint: canaryAsset.mint,
          costs: { setup: { lamports: "1559560" } } },
        raw: { requestId, transaction: input.packet },
        settlement,
      },
      policyCommitment: digest(investmentTerms), requestInputAtoms: "1000000", presentation: {},
    },
    profile: "jupiterz-investment-v0", policy: investmentTerms.version, eligibleForExecution: false as const,
  } as unknown as GeneralCanaryOrder;
  const balance = {
    environment: "gecko-mainnet" as const, network: "mainnet" as const,
    userId: evidence.userId, sessionId: evidence.sessionId, wallet: input.wallet,
    observedAt: clock, expiresAt: clock + 60_000, slot: "200",
    usdc: { account: input.spendAccount, atoms: "10000000", availableAtoms: "10000000" },
    xstock: { account: key(31), atoms: "0", availableAtoms: "0", mint: canaryAsset },
  } as unknown as CanaryBalance;
  const owner = { userId: evidence.userId, sessionId: evidence.sessionId, wallet: input.wallet };
  const simulation = {
    messageCommitment: input.messageCommitment, transactionCommitment: canonicalDigest(input.packet),
    balanceEffectCommitment: effects.balanceEffectCommitment, cpiCommitment: effects.cpiCommitment,
    inputDebitAtoms: "1000000", outputCreditAtoms: "286420", minimumOutputAtoms: "286420",
    slot: "200", observedAt: clock,
    costs: { feeLamports: "5000", rentLamports: "1559560", userPayableAdditionalLamports: "0", tradingRateBps: 1 },
  };
  return { order, balance, owner, effects, evidence, simulation };
}

function admin() {
  const host = process.env.DEBRO_TEST_POSTGRES_SOCKET;
  if (!host) throw new Error("DEBRO_TEST_POSTGRES_SOCKET is required");
  return postgres({ host, port: 5432, database: "postgres", user: "debro_fixture", password: "", ssl: false,
    max: 4, onnotice() {} });
}

export async function createDatabase(label: string) {
  const host = process.env.DEBRO_TEST_POSTGRES_SOCKET;
  if (!host) throw new Error("DEBRO_TEST_POSTGRES_SOCKET is required");
  const name = `debro_fin_${label}_${process.pid}`.replace(/[^a-z0-9_]/gu, "_").slice(0, 60);
  const root = admin();
  await root.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await root.unsafe(`CREATE DATABASE ${name}`);
  const sql = postgres({ host, port: 5432, database: name, user: "debro_fixture", password: "", ssl: false,
    max: 8, onnotice() {} });
  return {
    sql, name,
    async apply(names: readonly string[] = migrations) {
      // Migrations contain explicit BEGIN/COMMIT, so they need one reserved
      // session rather than a pooled connection.
      const migration = await sql.reserve();
      try {
        for (const name of names) {
          await migration.unsafe(await readFile(new URL(`../../db/migrations/${name}.sql`, import.meta.url), "utf8"));
        }
      } finally {
        migration.release();
      }
    },
    async close() {
      await sql.end({ timeout: 1 });
      await root.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await root.end({ timeout: 1 });
    },
  };
}

export async function enroll(sql: Sql, id = appId) {
  await sql`INSERT INTO debro_transactions.canary_environment VALUES ('gecko-mainnet', ${"5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d"}, ${id})`;
}

export function addressBytes(value: Address) {
  return getAddressEncoder().encode(value);
}
