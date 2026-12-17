import type { MainnetTransactionEnvironment } from "./canary-storage.mts";
import { logExternal, type ExternalCheck } from "./external-diagnostics.mts";
import { randomUUID } from "node:crypto";
import type { Sql } from "postgres";
import { address, type createSolanaRpc } from "@solana/kit";
import { decimalAmount, mintQuantityRatio, rawAtomsToScaledUi } from "../xstocks/mint-amounts.mts";
import type { VerifiedAsset } from "../market-data/verified-assets.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { u64 } from "./amounts.mts";
import { canonicalDigest } from "./reconciliation.mts";
import { decodeTransactionBase64, decodeV0Transaction, validateManagedWalletSignature } from "./wire.mts";
import { jupiterNoRoute, jupiterRequestId, jupiterResponseObject, normalizeJupiterOrder } from "./jupiter-contract.mts";
import { jupiterGetDeadlineMs } from "./jupiter-request-coordinator.mts";
import type { createCanaryReader } from "./mainnet-canary.mts";
import type { createJupiterDiagnosticOrderGet } from "./jupiter-quote-transport.mts";
import { type ExecuteResult } from "./jupiter-adapter.mts";
import { slippageRequestBps, type SlippageSetting } from "./slippage-settings.mts";
import { buildExternalOrder, ExternalFundingRequired } from "./external-build.mts";
import { authorizeExternalPacket, broadcastExternalPacket, externalLifetimeValid, reconcileExternalPacket, releaseExpiredApproval } from "./external-execution.mts";
import type { SigningDiagnosticReason } from "./signing-diagnostics.mts";

type JSONValue = Parameters<Sql["json"]>[0];

type Reader = ReturnType<typeof createCanaryReader>;
type OrderGet = ReturnType<typeof createJupiterDiagnosticOrderGet>;
type Direction = "buy" | "sell";
type Owner = { userId: string; sessionId: string; wallet: string };
type OrderRow = {
  id: string;
  user_id: string;
  session_id: string;
  wallet: string;
  asset_id: string;
  asset_mint: string;
  asset_decimals: number;
  quantity_scale: { numerator: string; denominator: string };
  direction: Direction;
  input_mint: string;
  output_mint: string;
  input_atoms: string;
  requested_slippage_bps: number | null;
  output_atoms: string | null;
  minimum_output_atoms: string | null;
  provider_request_id: string | null;
  transaction: string | null;
  last_valid_block_height: string | null;
  provider_expires_at_ms: string | null;
  economics: Record<string, unknown> | null;
  display: Record<string, string> | null;
  commitment: string | null;
  message_commitment: string | null;
  status: "ordering" | "unavailable" | "reviewed" | "approved" | "pending" | "succeeded" | "failed" | "unresolved";
  order_error: string | null;
  signature: string | null;
  execute_result: Record<string, unknown> | null;
  submission_id: string | null;
  submission_at_ms: string | null;
  created_at_ms: string;
  updated_at_ms: string;
};

export class JupiterManagedTradingFailure extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  readonly reason?: SigningDiagnosticReason;
  constructor(message: string, status: number = 422, retryAfterMs?: number, reason?: SigningDiagnosticReason) {
    super(message);
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.reason = reason;
  }
}

function providerMessage(value: unknown, fallback: string) {
  if (typeof value !== "string") return fallback;
  const message = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 400);
  return message || fallback;
}

async function commitmentOf(messageBytes: Uint8Array) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", messageBytes as BufferSource));
  return Array.from(digest, byte => byte.toString(16).padStart(2, "0")).join("");
}

function pricePerShare(input: string, output: string) {
  const [whole, fraction = ""] = input.split(".");
  const [outWhole, outFraction = ""] = output.split(".");
  const inputAtoms = BigInt(whole + fraction);
  const outputAtoms = BigInt(outWhole + outFraction);
  const denominator = BigInt(10) ** BigInt(fraction.length);
  const outputScale = BigInt(10) ** BigInt(outFraction.length);
  if (!outputAtoms) throw new Error("invalid-jupiter-order-amount");
  return decimalAmount((inputAtoms * outputScale * BigInt(10) ** BigInt(12) + denominator * outputAtoms / BigInt(2)) /
    (denominator * outputAtoms), 12);
}

function orderEconomics(raw: Record<string, unknown>): Record<string, unknown> {
  const platform = raw.platformFee && typeof raw.platformFee === "object" && !Array.isArray(raw.platformFee)
    ? raw.platformFee as Record<string, unknown> : null;
  const fields = ["feeMint", "feeBps", "signatureFeeLamports", "signatureFeePayer", "prioritizationFeeLamports",
    "prioritizationFeePayer", "rentFeeLamports", "rentFeePayer", "gasless", "router", "mode", "priceImpact", "slippageBps"];
  const base = Object.fromEntries(fields.flatMap(field => raw[field] === null || raw[field] === undefined ? [] : [[field, raw[field]]]));
  if (!platform) return base;
  const platformFee = Object.fromEntries(["feeMint", "amount", "feeBps"]
    .flatMap(field => platform[field] === null || platform[field] === undefined ? [] : [[field, platform[field]]]));
  return { ...base, platformFee };
}

function orderDisplay(inputAtoms: string, outputAtoms: string, minimumOutputAtoms: string, direction: Direction,
  balance: Awaited<ReturnType<Reader["balance"]>>, expiresAt: number, at: number) {
  const cash = (atoms: string) => decimalAmount(u64(atoms), walletNetworks.mainnet.usdcDecimals);
  const shares = (atoms: string) => rawAtomsToScaledUi(atoms, balance.xstock.mint, at);
  const input = direction === "buy" ? cash(inputAtoms) : shares(inputAtoms);
  const output = direction === "buy" ? shares(outputAtoms) : cash(outputAtoms);
  const minimum = direction === "buy" ? shares(minimumOutputAtoms) : cash(minimumOutputAtoms);
  return {
    input, output, minimum, orderPrice: pricePerShare(direction === "buy" ? input : output, direction === "buy" ? output : input),
    expiresAt,
  };
}

export function createJupiterManagedTrading(input: {
  config: { environment: MainnetTransactionEnvironment; network: "mainnet"; tradingEnabled: boolean; jupiterApiKey: string };
  reader: Reader;
  rpc: ReturnType<typeof createSolanaRpc>;
  sql: Sql;
  orderGet: (wallet: string) => OrderGet;
  execute: (input: { requestId: string; signedTransaction: string; lastValidBlockHeight: string | null;
    inputAtoms: string; outputAtoms: string; minimumOutputAtoms: string }) => Promise<ExecuteResult>;
  statusLookup: (signature: string) => Promise<ExecuteResult | null>;
  now?: () => number;
}) {
  const { config, reader, sql, statusLookup } = input;
  const { environment } = config;
  const now = input.now ?? Date.now;
  function checkDevelopmentIntake() {
    if (config.environment === "development" && !config.tradingEnabled) throw new Error("mainnet-trading-disabled");
  }
  const columnList = `id, user_id, session_id, wallet, asset_id, asset_mint, asset_decimals, quantity_scale, direction,
    input_mint, output_mint, input_atoms, requested_slippage_bps, output_atoms, minimum_output_atoms, provider_request_id, transaction,
    last_valid_block_height, provider_expires_at_ms, economics, display, commitment, message_commitment, status, order_error, signature,
    execute_result, submission_id, submission_at_ms, created_at_ms, updated_at_ms`;

  async function load(owner: Owner, id: string) {
    const [row] = await sql.unsafe<OrderRow[]>(`SELECT ${columnList} FROM debro_transactions.jupiter_managed_orders
      WHERE id = $1 AND environment = $5 AND user_id = $2 AND session_id = $3 AND wallet = $4`,
    [id, owner.userId, owner.sessionId, owner.wallet, environment]);
    if (!row) throw new Error("jupiter-order-unavailable");
    return row;
  }

  function review(row: OrderRow) {
    if (row.status === "unavailable") throw new JupiterManagedTradingFailure(row.order_error ?? "Jupiter could not build this order. Review again.");
    if (row.status === "ordering") throw new JupiterManagedTradingFailure("Your Jupiter order is still being prepared. Try Review again shortly.", 409, 500);
    if (row.status !== "reviewed" || !row.commitment || !row.output_atoms || !row.minimum_output_atoms || !row.display) {
      throw new JupiterManagedTradingFailure("This Jupiter order can no longer be reviewed. Request a new order.", 409);
    }
    if (row.provider_expires_at_ms !== null && now() >= Number(row.provider_expires_at_ms)) {
      throw new JupiterManagedTradingFailure("This Jupiter order expired. Request a new order.", 409);
    }
    return {
      operationId: row.id,
      commitment: row.commitment,
      // Both modes use this journal and bypass the legacy approval service.
      managed: true as const,
      terms: {
        inputAtoms: row.input_atoms,
        outputAtoms: row.output_atoms,
        minimumOutputAtoms: row.minimum_output_atoms,
        expiresAt: row.provider_expires_at_ms === null ? Number.MAX_SAFE_INTEGER : Number(row.provider_expires_at_ms),
        display: row.display,
      },
      presentedAt: Number(row.created_at_ms),
      canConfirm: config.tradingEnabled,
      requestInputAtoms: row.input_atoms,
      providerEconomics: row.economics?.executionMode === "build" ? {
        executionMode: "build", networkFeeLamports: row.economics.networkFeeLamports,
        rentFeeLamports: row.economics.rentFeeLamports, slippageBps: row.economics.slippageBps,
      } : row.economics,
      ...(typeof row.economics?.slippageBps === "number" ? { slippageBps: row.economics.slippageBps } : {}),
      ...(typeof row.economics?.priceImpact === "number" ? { priceImpactPercent: row.economics.priceImpact } : {}),
      ...(row.requested_slippage_bps === null ? {} : { requestedSlippageBps: row.requested_slippage_bps }),
    };
  }

  async function authorize(token: string, wallet: string, identity?: Awaited<ReturnType<Reader["authorize"]>>, recovery = false) {
    if (!config.tradingEnabled && !(config.environment === "development" && recovery)) throw new Error("mainnet-trading-disabled");
    const verified = identity ?? await reader.authorize(token, wallet);
    if (verified.selectedWallet !== wallet || verified.expiresAt * 1000 <= now()) throw new Error("unauthorized-wallet");
    return verified;
  }

  function managedOrder(raw: Record<string, unknown>, wallet: string, inputMint: string, outputMint: string, inputAtoms: string) {
    const normalized = normalizeJupiterOrder(raw, now());
    if (normalized.inputMint !== inputMint || normalized.outputMint !== outputMint ||
        normalized.inputAtoms !== inputAtoms || raw.taker !== wallet || raw.swapMode !== "ExactIn" ||
        !normalized.transaction || raw.transactionVersion !== undefined && raw.transactionVersion !== 0 ||
        !normalized.outputAtoms || !normalized.minimumOutputAtoms ||
        u64(normalized.minimumOutputAtoms) > u64(normalized.outputAtoms)) {
      throw new Error("Jupiter order did not match the requested wallet, mints and amount.");
    }
    const packet = decodeV0Transaction(normalized.transaction);
    if (!packet.signers.includes(address(wallet))) throw new Error("Jupiter order does not require the selected wallet signature.");
    const lastValidBlockHeight = raw.lastValidBlockHeight == null ? null : String(u64(raw.lastValidBlockHeight));
    return { ...normalized, transaction: normalized.transaction, outputAtoms: normalized.outputAtoms,
      minimumOutputAtoms: normalized.minimumOutputAtoms, lastValidBlockHeight,
      economics: { ...orderEconomics(raw), executionMode: "managed" } };
  }

  async function prepareReview(token: string, wallet: string, asset: VerifiedAsset, direction: Direction,
    inputAtoms: string, key: string, signal?: AbortSignal, slippage?: SlippageSetting,
    identity?: Awaited<ReturnType<Reader["authorize"]>>) {
    const verified = await authorize(token, wallet, identity);
    const owner = { userId: verified.userId, sessionId: verified.sessionId, wallet };
    const [existing] = await sql.unsafe<OrderRow[]>(`SELECT ${columnList} FROM debro_transactions.jupiter_managed_orders
      WHERE environment = $5 AND user_id = $1 AND session_id = $2 AND wallet = $3 AND idempotency_key = $4`,
    [owner.userId, owner.sessionId, owner.wallet, key, environment]);
    if (existing) {
      if (existing.asset_id !== asset.assetId || existing.direction !== direction || existing.input_atoms !== inputAtoms ||
          existing.requested_slippage_bps !== (slippageRequestBps(slippage) ?? null)) {
        throw new JupiterManagedTradingFailure("This review key is already bound to different order details.", 409);
      }
      return review(existing);
    }

    if (verified.walletKind !== "external" && verified.walletKind !== "embedded") {
      throw new JupiterManagedTradingFailure("Could not verify the selected wallet type. Reconnect it and review again.");
    }
    const build = verified.walletKind === "external";
    if (config.environment === "development" && !build) throw new Error("development-external-wallet-required");
    const amount = u64(inputAtoms);
    if (amount <= BigInt(0)) throw new JupiterManagedTradingFailure("Enter a positive amount.", 400);
    const balance = await reader.balance(token, wallet, asset, signal, verified);
    const spend = direction === "buy" ? balance.usdc : balance.xstock;
    if (amount > u64(spend.availableAtoms)) throw new JupiterManagedTradingFailure(
      direction === "buy" ? "Insufficient USDC balance." : "Insufficient share balance.", 422);
    const scale = mintQuantityRatio("1", balance.xstock.mint, now());
    const inputMint = direction === "buy" ? walletNetworks.mainnet.usdcMint : asset.mint;
    const outputMint = direction === "buy" ? asset.mint : walletNetworks.mainnet.usdcMint;
    const id = randomUUID();
    const at = now();
    const quantityScale = { numerator: String(scale.numerator), denominator: String(scale.denominator) };
    checkDevelopmentIntake();
    const [created] = await sql.unsafe<OrderRow[]>(`INSERT INTO debro_transactions.jupiter_managed_orders (
      id, environment, user_id, session_id, wallet, idempotency_key, asset_id, asset_mint, asset_decimals,
      quantity_scale, direction, input_mint, output_mint, input_atoms, requested_slippage_bps, status, created_at_ms, updated_at_ms
    ) VALUES ($1, $16, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12, $13, $14, 'ordering', $15, $15)
    ON CONFLICT (environment, user_id, session_id, wallet, idempotency_key) DO NOTHING
    RETURNING ${columnList}`, [id, owner.userId, owner.sessionId, owner.wallet, key, asset.assetId, asset.mint,
      asset.decimals, sql.json(quantityScale), direction, inputMint, outputMint, inputAtoms, slippageRequestBps(slippage) ?? null, at, environment]);
    if (!created) {
      const [concurrent] = await sql.unsafe<OrderRow[]>(`SELECT ${columnList} FROM debro_transactions.jupiter_managed_orders
        WHERE environment = $5 AND user_id = $1 AND session_id = $2 AND wallet = $3 AND idempotency_key = $4`,
      [owner.userId, owner.sessionId, owner.wallet, key, environment]);
      if (!concurrent) throw new Error("Jupiter order could not be saved.");
      return review(concurrent);
    }

    let response: Awaited<ReturnType<OrderGet>>;
    try {
      response = await input.orderGet(wallet)({ inputMint, outputMint, inputAtoms }, true,
        slippageRequestBps(slippage) === undefined ? undefined : { slippageBps: slippageRequestBps(slippage) }, {
        build, budget: { remaining: 1, deadline: now() + jupiterGetDeadlineMs, signal },
      });
    } catch {
      if (build) logExternal(id, { stage: "build-request", reason: "request-failed" }, "rejected");
      await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
        order_error = $1, updated_at_ms = $2 WHERE id = $3 AND environment = $4 AND status = 'ordering'`,
      ["Jupiter order request failed. Review again to retry.", now(), id, environment]);
      throw new JupiterManagedTradingFailure("Jupiter order request failed. Review again to retry.", 503);
    }

    let raw: Record<string, unknown> | null = null;
    if (response.kind === "response") {
      try { raw = jupiterResponseObject(response.body); } catch { raw = null; }
    }
    if (!raw || response.kind !== "response" || ![200, 400].includes(response.status)) {
      if (build) logExternal(id, {
        stage: response.kind === "response" || response.kind === "malformed-response" ? "build-response" : "build-request",
        reason: response.kind !== "response" ? response.kind : !raw ? "malformed-response" : "http-error",
      }, "rejected");
      const message = response.kind === "rate-limited" ? "Jupiter rate limit reached. Wait for the provider's cooldown, then review again."
        : response.kind === "timeout" ? "Jupiter did not return an order before its request deadline. Review again."
        : response.kind === "coordination-failure" ? "Jupiter request coordination is temporarily unavailable."
        : response.kind === "missing-credentials" ? "Jupiter trading is not configured."
        : "Jupiter could not return an order. Review again.";
      await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
        order_error = $1, updated_at_ms = $2 WHERE id = $3 AND environment = $4 AND status = 'ordering'`, [message, now(), id, environment]);
      throw new JupiterManagedTradingFailure(message, response.kind === "rate-limited" ? 429 : 503,
        response.kind === "rate-limited" && "retryAt" in response && response.retryAt !== undefined
          ? Math.max(100, response.retryAt - now()) : undefined);
    }
    if (jupiterNoRoute(raw)) {
      if (build) logExternal(id, { stage: "build-response", reason: "no-route" }, "rejected");
      const message = providerMessage(build ? null : raw.errorMessage ?? raw.error, "Jupiter found no route for this order.");
      await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
        order_error = $1, updated_at_ms = $2 WHERE id = $3 AND environment = $4 AND status = 'ordering'`, [message, now(), id, environment]);
      throw new JupiterManagedTradingFailure(message, 422);
    }
    if (response.status !== 200 || raw.transaction === "" || raw.errorMessage != null || raw.error != null) {
      if (build) logExternal(id, { stage: "build-response", reason: "provider-error" }, "rejected");
      const message = providerMessage(build ? null : raw.errorMessage ?? raw.error, "Jupiter could not build a transaction for this order.");
      await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
        order_error = $1, updated_at_ms = $2 WHERE id = $3 AND environment = $4 AND status = 'ordering'`, [message, now(), id, environment]);
      throw new JupiterManagedTradingFailure(message, 422);
    }

    const check: ExternalCheck = { stage: "build-response" };
    try {
      const order = build
        ? { ...await buildExternalOrder(raw, { id, wallet, inputMint, outputMint, inputAtoms,
          slippageBps: slippageRequestBps(slippage), signal, quantityScale }, input.rpc, check),
          // /build has no managed execution ID. Namespace our local correlation key.
          requestId: "build-" + id, expiresAt: null }
        : managedOrder(raw, wallet, inputMint, outputMint, inputAtoms);
      check.stage = "review";
      const { lastValidBlockHeight, expiresAt: providerExpiresAt, economics } = order;
      const expiresAt = providerExpiresAt ?? Number.MAX_SAFE_INTEGER;
      const display = orderDisplay(inputAtoms, order.outputAtoms, order.minimumOutputAtoms, direction, balance, expiresAt, now());
      const commitment = canonicalDigest({ environment: config.environment, owner, assetId: asset.assetId, mint: asset.mint,
        direction, inputMint, outputMint, inputAtoms, outputAtoms: order.outputAtoms,
        minimumOutputAtoms: order.minimumOutputAtoms, requestId: order.requestId,
        transaction: order.transaction, lastValidBlockHeight, providerExpiresAt, display, economics });
      const updatedAt = now();
      checkDevelopmentIntake();
      const [saved] = await sql.unsafe<OrderRow[]>(`UPDATE debro_transactions.jupiter_managed_orders SET
        output_atoms = $1, minimum_output_atoms = $2, provider_request_id = $3, transaction = $4,
        last_valid_block_height = $5, provider_expires_at_ms = $6, economics = $7::jsonb, display = $8::jsonb,
        commitment = $9, status = 'reviewed', updated_at_ms = $10
        WHERE id = $11 AND environment = $12 AND status = 'ordering' RETURNING ${columnList}`,
      [order.outputAtoms, order.minimumOutputAtoms, jupiterRequestId(order.requestId),
        order.transaction, lastValidBlockHeight, providerExpiresAt, sql.json(economics as JSONValue),
        sql.json(display as JSONValue), commitment, updatedAt, id, environment]);
      if (!saved) throw new Error("Jupiter order review was already completed.");
      return review(saved);
    } catch (error) {
      if (build) logExternal(id, check, "rejected", error);
      const message = build && !(error instanceof ExternalFundingRequired)
        ? "The transaction or its costs could not be verified. Review again."
        : providerMessage(error instanceof Error ? error.message : null, "Jupiter returned an unusable order.");
      await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
        order_error = $1, updated_at_ms = $2 WHERE id = $3 AND environment = $4 AND status = 'ordering'`, [message, now(), id, environment]);
      throw new JupiterManagedTradingFailure(message, 422);
    }
  }

  /** Release expired orders that are stuck in reviewed/approved without submission, across sessions. */
  async function releaseExpiredOrders(owner: Pick<Owner, "userId" | "wallet">) {
    const at = now();
    await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
      order_error = 'Order expired before submission.', updated_at_ms = $1
      WHERE user_id = $2 AND wallet = $3 AND environment = $4
        AND status IN ('reviewed', 'approved')
        AND provider_expires_at_ms IS NOT NULL
        AND provider_expires_at_ms <= $1
        AND submission_id IS NULL`, [at, owner.userId, owner.wallet, environment]);
  }

  async function rejectUnsigned(row: OrderRow, message: string): Promise<never> {
    const [released] = await sql`UPDATE debro_transactions.jupiter_managed_orders SET status = 'unavailable',
      order_error = ${message}, updated_at_ms = ${now()}
      WHERE id = ${row.id} AND environment = ${environment} AND status IN ('reviewed', 'approved') AND submission_id IS NULL RETURNING id`;
    if (!released) throw new JupiterManagedTradingFailure("Check the status of this order before continuing.", 409);
    throw new JupiterManagedTradingFailure(message, 422, undefined, "invalid-response");
  }

  async function startSigning(token: string, wallet: string, id: string, commitment: string,
    identity?: Awaited<ReturnType<Reader["authorize"]>>) {
    const verified = await authorize(token, wallet, identity);
    const owner = { userId: verified.userId, sessionId: verified.sessionId, wallet };
    await releaseExpiredOrders(owner);
    const row = await load(owner, id);
    if (row.commitment !== commitment || !["reviewed", "approved"].includes(row.status) ||
        !row.transaction || !row.provider_request_id) throw new JupiterManagedTradingFailure("Jupiter order is no longer available for signing.", 409);
    if (row.provider_expires_at_ms !== null && now() >= Number(row.provider_expires_at_ms)) {
      throw new JupiterManagedTradingFailure("Jupiter order expired. Review again for a current order.", 409);
    }
    const build = row.economics?.executionMode === "build";
    if (config.environment === "development" && (!build || verified.walletKind !== "external")) {
      throw new Error("development-external-wallet-required");
    }
    if (build && !await externalLifetimeValid(input.rpc, row)) {
      logExternal(row.id, { stage: "lifetime", reason: "expired-blockhash" }, "rejected");
      return rejectUnsigned(row, "The transaction expired. Nothing was submitted. Review again.");
    }
    const packet = decodeV0Transaction(row.transaction);
    if (!packet.signers.includes(address(wallet))) throw new Error("Jupiter order no longer requires the selected wallet.");
    const digest = await commitmentOf(packet.messageBytes);
    if (row.status === "reviewed") {
      await releaseExpiredApproval(sql, input.rpc, wallet, now, environment);
      await sql.begin(async tx => {
        // Serialize the reservation with legacy approvals and other sessions.
        await tx`SELECT pg_advisory_xact_lock(38142097, hashtext(${wallet}))`;
        const [busy] = await tx`SELECT 1 FROM debro_transactions.jupiter_managed_orders
          WHERE environment = ${environment} AND wallet = ${wallet} AND id <> ${id}
            AND ((status IN ('pending', 'unresolved') AND (${build} OR economics->>'executionMode' = 'build'))
              OR (status = 'approved' AND economics->>'executionMode' = 'build')) LIMIT 1`;
        if (busy) throw new JupiterManagedTradingFailure("Finish the outstanding wallet order before signing another.", 409);
        if (build) {
          const [held] = await tx`SELECT 1 FROM debro_transactions.intents
            WHERE wallet = ${wallet} AND canary_policy IS NOT NULL AND reservation = 'held' LIMIT 1`;
          if (held) throw new JupiterManagedTradingFailure("An earlier transaction still holds funds in this wallet.", 409);
        }
        checkDevelopmentIntake();
        const [approved] = await tx`UPDATE debro_transactions.jupiter_managed_orders SET
          status = 'approved', approved_at_ms = ${now()}, updated_at_ms = ${now()}, message_commitment = ${digest}
          WHERE id = ${id} AND environment = ${environment} AND status = 'reviewed' AND commitment = ${commitment} RETURNING id`;
        if (!approved) throw new JupiterManagedTradingFailure("Jupiter order was already claimed for signing.", 409);
      });
    }
    checkDevelopmentIntake();
    return {
      executionMode: build ? "build" : "managed",
      transaction: row.transaction,
      requestId: row.provider_request_id,
      lastValidBlockHeight: row.last_valid_block_height,
      expiresAt: row.provider_expires_at_ms === null ? Number.MAX_SAFE_INTEGER : Number(row.provider_expires_at_ms),
      commitment: row.commitment,
      messageCommitment: digest,
      expected: { feePayer: packet.signers[0], signers: packet.signers, recentBlockhash: packet.message.lifetimeToken },
    };
  }

  async function submit(token: string, wallet: string, id: string, commitment: string,
    signedTransaction: string, identity?: Awaited<ReturnType<Reader["authorize"]>>) {
    const verified = await authorize(token, wallet, identity);
    const owner = { userId: verified.userId, sessionId: verified.sessionId, wallet };
    const row = await load(owner, id);
    if (row.commitment !== commitment || row.status !== "approved" || !row.transaction || !row.provider_request_id ||
        !row.output_atoms || !row.minimum_output_atoms) throw new JupiterManagedTradingFailure("Jupiter order is no longer available for submission.", 409);
    if (row.provider_expires_at_ms !== null && now() >= Number(row.provider_expires_at_ms)) {
      throw new JupiterManagedTradingFailure("Jupiter order expired before submission. Review again for a current order.", 409);
    }
    if (!row.message_commitment) {
      throw new JupiterManagedTradingFailure("Jupiter order is missing message commitment. Please restart signing.", 409);
    }
    if (config.environment === "development" && (row.economics?.executionMode !== "build" || verified.walletKind !== "external")) {
      throw new Error("development-external-wallet-required");
    }
    if (row.economics?.executionMode === "build") {
      const check: ExternalCheck = { stage: "wallet-validation" };
      let proof;
      try {
        proof = await authorizeExternalPacket(input.rpc, row, signedTransaction, check);
      } catch (error) {
        logExternal(row.id, check, "rejected", error);
        const message = error instanceof ExternalFundingRequired ? error.message :
          error instanceof Error && error.message === "expired-blockhash" ? "The transaction expired." :
          "The signed transaction or its effects could not be verified.";
        return rejectUnsigned(row, message + " Nothing was submitted. Review again.");
      }
      const at = now();
      if (at >= verified.expiresAt * 1000) {
        logExternal(row.id, { stage: "session", reason: "session-expired" }, "rejected");
        return rejectUnsigned(row, "Session expired. Nothing was submitted. Review again.");
      }
      checkDevelopmentIntake();
      const [claimed] = await sql.unsafe<OrderRow[]>(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'pending',
        submission_id = $1, submission_at_ms = $2, updated_at_ms = $2, signature = $3, execute_result = $4::jsonb
        WHERE id = $5 AND commitment = $6 AND environment = $7 AND status = 'approved' AND submission_id IS NULL
        RETURNING ${columnList}`, [randomUUID(), at, proof.signature, sql.json(proof as JSONValue), id, commitment, environment]);
      if (!claimed) throw new JupiterManagedTradingFailure("Check the status of this order before continuing.", 409);
      await broadcastExternalPacket(input.rpc, signedTransaction).then(
        () => logExternal(row.id, { stage: "rpc-submission" }, "acknowledged"),
        () => logExternal(row.id, { stage: "rpc-submission" }, "ambiguous"),
      );
      return operationStatus(claimed);
    }
    try {
      await validateManagedWalletSignature(
        decodeTransactionBase64(row.transaction),
        decodeTransactionBase64(signedTransaction),
        wallet,
        row.message_commitment
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      const reason: SigningDiagnosticReason = message === "changed-transaction-message" ? "modified-message-bytes"
        : message === "changed-signature-slot" ? "modified-signature-slot"
        : message === "unapproved-transaction-message" ? "unapproved-message"
        : ["missing-wallet-signature", "invalid-transaction-signature", "invalid-wallet-signature", "unexpected-wallet-signer"].includes(message)
          ? "invalid-signature" : "invalid-response";
      const detail = reason === "modified-message-bytes"
        ? "The wallet returned a different transaction message than the Jupiter order. Reopen Review and approve the unchanged order."
        : reason === "modified-signature-slot"
        ? "The wallet changed a signature slot other than its own. Reopen Review and try again."
        : reason === "unapproved-message"
        ? "The signing approval does not match the issued Jupiter order. Reopen Review."
        : "The wallet response did not sign the exact Jupiter order. Reopen Review and approve the unchanged order.";
      throw new JupiterManagedTradingFailure(detail, 422, undefined, reason);
    }
    const attemptId = randomUUID();
    const submissionAt = now();
    const claimed = await sql.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(38142097, hashtext(${wallet}))`;
      const [result] = await tx.unsafe<OrderRow[]>(`UPDATE debro_transactions.jupiter_managed_orders SET status = 'pending',
      submission_id = $1, submission_at_ms = $2, updated_at_ms = $2
      WHERE id = $3 AND user_id = $4 AND session_id = $5 AND wallet = $6 AND environment = $8
        AND commitment = $7 AND status = 'approved' AND submission_id IS NULL
        AND NOT EXISTS (SELECT 1 FROM debro_transactions.jupiter_managed_orders
          WHERE wallet = $6 AND environment = $8 AND status IN ('approved', 'pending') AND economics->>'executionMode' = 'build')
      RETURNING ${columnList}`, [attemptId, submissionAt, id, owner.userId, owner.sessionId, owner.wallet, commitment, environment]);
      return result;
    });
    if (!claimed) throw new JupiterManagedTradingFailure("This Jupiter order has already been submitted or is no longer available.", 409);

    let outcome: ExecuteResult;
    try {
      outcome = await input.execute({
        requestId: claimed.provider_request_id!,
        signedTransaction,
        lastValidBlockHeight: claimed.last_valid_block_height,
        inputAtoms: claimed.input_atoms,
        outputAtoms: claimed.output_atoms!,
        minimumOutputAtoms: claimed.minimum_output_atoms!,
      });
    } catch {
      outcome = { kind: "ambiguous", reason: "transport" };
    }
    // If ambiguous but we have a signature, try to look up the actual status from Jupiter
    if (outcome.kind === "ambiguous" && outcome.signature) {
      const lookedUp = await statusLookup(outcome.signature);
      if (lookedUp) outcome = lookedUp;
    }
    const status = outcome.kind === "reported-success" ? "succeeded" : outcome.kind === "rejected" ? "failed" : "unresolved";
    const signatureValue = outcome.kind === "reported-success" ? outcome.signature :
      outcome.kind === "ambiguous" && outcome.signature ? outcome.signature : null;
    const result = {
      ...(outcome.kind === "reported-success" ? {
        status: outcome.kind, signature: outcome.signature, slot: outcome.slot,
        inputAtoms: outcome.inputAtoms, outputAtoms: outcome.outputAtoms,
      } : outcome),
    };
    let persisted = false;
    try {
      await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = $1, signature = $2,
        execute_result = $3::jsonb, updated_at_ms = $4
        WHERE id = $5 AND submission_id = $6 AND environment = $7 AND status = 'pending'`,
      [status, signatureValue, sql.json(result as JSONValue), now(), id, attemptId, environment]);
      persisted = true;
    } catch {
      console.error(JSON.stringify({ event: "jupiter_managed_result_persist_failed", orderId: id }));
    }
    if (!persisted) return { ...operationStatus({ ...claimed, status: "pending", signature: null, execute_result: null }),
      providerStatus: "unresolved", providerMessage: "Jupiter returned a result that could not be saved. Check your portfolio before starting another order." };
    return operationStatus({ ...claimed, status, signature: signatureValue, execute_result: result });
  }

  function operationStatus(row: OrderRow, sessionId?: string) {
    const state = row.status === "succeeded" ? "finalized" : row.status === "failed" ? "failed" :
      row.status === "unavailable" ? "expired" :
      row.status === "reviewed" || row.status === "approved" || row.status === "ordering" ? "prepared" : "pending";
    const build = row.economics?.executionMode === "build";
    const execute = row.execute_result;
    const isSuccess = row.status === "succeeded";
    // A recovered on-chain success may only prove the signature and slot. Never
    // substitute the pre-trade estimate (or zero) for an unverified output.
    const settledInput = isSuccess && typeof execute?.inputAtoms === "string" ? execute.inputAtoms : row.input_atoms;
    const settledOutput = isSuccess
      ? (typeof execute?.outputAtoms === "string" ? execute.outputAtoms : undefined)
      : row.output_atoms ?? undefined;
    const shares = (atoms: string) => decimalAmount(u64(atoms) * BigInt(row.quantity_scale.numerator) *
      BigInt(10) ** BigInt(row.asset_decimals) / BigInt(row.quantity_scale.denominator), row.asset_decimals);
    const input = settledInput ? (row.direction === "buy" ? decimalAmount(u64(settledInput), 6) : shares(settledInput)) : "";
    const output = settledOutput ? (row.direction === "buy" ? shares(settledOutput) : decimalAmount(u64(settledOutput), 6)) : undefined;
    return {
      operationId: row.id, status: state, executionMode: build ? "build" : "managed",
      ...(build && isSuccess && execute && output && {
        settlementSlot: execute.slot, settledAt: execute.blockTimeMs,
        portfolioEffects: execute.portfolioEffects && { ...execute.portfolioEffects as object, operationId: row.id, slot: execute.slot },
        settlement: { direction: row.direction, input, output, sponsored: false, additional: null,
          scaled: BigInt(row.quantity_scale.numerator) * BigInt(10) ** BigInt(row.asset_decimals) !== BigInt(row.quantity_scale.denominator),
          nativeCosts: decimalAmount(u64(execute.userNetworkLamports) + u64(execute.userSetupLamports), 9) },
      }),
      stage: isSuccess ? "investment-finalized" : row.status === "pending" || row.status === "unresolved"
        ? "investment-pending" : undefined,
      summary: { direction: row.direction, input, ...(output === undefined ? {} : { output }) },
      submittedAt: row.submission_at_ms === null ? undefined : Number(row.submission_at_ms),
      uncertain: row.status === "pending" || row.status === "unresolved",
      canResumeSigning: (config.environment !== "development" || config.tradingEnabled) && row.status === "approved" && (sessionId === undefined || row.session_id === sessionId) &&
        (row.provider_expires_at_ms === null || now() < Number(row.provider_expires_at_ms)),
      commitment: row.commitment,
      messageCommitment: row.message_commitment,
      providerStatus: row.status,
      providerResult: build ? { signature: row.signature, slot: execute?.slot,
        inputAtoms: execute?.inputAtoms, outputAtoms: execute?.outputAtoms } : execute,
      providerMessage: typeof execute?.message === "string" ? execute.message :
        typeof execute?.error === "string" ? execute.error : row.order_error ?? undefined,
    };
  }

  async function status(token: string, wallet: string, id: string, identity?: Awaited<ReturnType<Reader["authorize"]>>) {
    const verified = await authorize(token, wallet, identity, true);
    await releaseExpiredApproval(sql, input.rpc, wallet, now, environment);
    // Allow cross-session status read for the same authenticated user and wallet.
    // Signing/submission still require the original session (enforced in startSigning/submit).
    const [row] = await sql.unsafe<OrderRow[]>(`SELECT ${columnList} FROM debro_transactions.jupiter_managed_orders
      WHERE id = $1 AND environment = $4 AND user_id = $2 AND wallet = $3`,
    [id, verified.userId, wallet, environment]);
    if (!row) return null;
    if (row.economics?.executionMode === "build") {
      if (row.status === "pending" && row.signature) {
        // Unknown status, missing metadata or contradictory evidence must keep the hold.
        const receipt = await reconcileExternalPacket(input.rpc, row).catch(error => {
          logExternal(row.id, { stage: "reconciliation" }, "pending", error);
          return null;
        });
        if (receipt) {
          const [updated] = await sql.unsafe<OrderRow[]>(`UPDATE debro_transactions.jupiter_managed_orders
            SET status = $1, execute_result = $2::jsonb, updated_at_ms = $3
            WHERE id = $4 AND environment = $6 AND status = 'pending' AND signature = $5 RETURNING ${columnList}`,
          [receipt.status === "reported-success" ? "succeeded" : "failed", sql.json(receipt as JSONValue), now(), id, row.signature, environment]);
          if (updated) {
            logExternal(row.id, { stage: "reconciliation" },
              receipt.status === "reported-success" ? "succeeded" : receipt.status === "expired" ? "expired" : "failed");
            return operationStatus(updated, verified.sessionId);
          }
        }
      }
      return operationStatus(row, verified.sessionId);
    }
    // If status is unresolved/pending with a signature, try to resolve via Jupiter
    if ((row.status === "unresolved" || row.status === "pending") && row.signature) {
      const execute = row.execute_result as Record<string, unknown> | null;
      const isAmbiguous = execute && (execute.kind === "ambiguous" || execute.kind === "unresolved");
      if (isAmbiguous) {
        const lookedUp = await statusLookup(row.signature);
        if (lookedUp) {
          const resolvedStatus = lookedUp.kind === "reported-success" ? "succeeded" : lookedUp.kind === "rejected" ? "failed" : "unresolved";
          const lookedUpSignature = lookedUp.kind === "reported-success" ? lookedUp.signature : row.signature;
          const result = {
            ...(lookedUp.kind === "reported-success" ? {
              status: lookedUp.kind, signature: lookedUp.signature, slot: lookedUp.slot,
              inputAtoms: lookedUp.inputAtoms, outputAtoms: lookedUp.outputAtoms,
            } : lookedUp),
          };
          await sql.unsafe(`UPDATE debro_transactions.jupiter_managed_orders SET status = $1, signature = $2,
            execute_result = $3::jsonb, updated_at_ms = $4
            WHERE id = $5 AND environment = $6 AND status IN ('pending', 'unresolved')`,
          [resolvedStatus, lookedUpSignature, sql.json(result as JSONValue), now(), id, environment]);
          const updatedRow: OrderRow = { ...row, status: resolvedStatus as OrderRow["status"], signature: lookedUpSignature, execute_result: result };
          return operationStatus(updatedRow, verified.sessionId);
        }
      }
    }
    return operationStatus(row, verified.sessionId);
  }

  async function current(token: string, wallet: string, assetId: string, identity?: Awaited<ReturnType<Reader["authorize"]>>) {
    const verified = await authorize(token, wallet, identity, true);
    await releaseExpiredOrders({ userId: verified.userId, wallet });
    await releaseExpiredApproval(sql, input.rpc, wallet, now, environment);
    // Discovery is owner+wallet scoped so a new session can see an outstanding
    // order. Signing and submission still load by the original session.
    const [row] = await sql.unsafe<OrderRow[]>(`SELECT ${columnList} FROM debro_transactions.jupiter_managed_orders
      WHERE environment = $4 AND user_id = $1 AND wallet = $2 AND asset_id = $3
        AND status IN ('approved', 'pending', 'unresolved')
      ORDER BY submission_id IS NOT NULL DESC, created_at_ms DESC LIMIT 1`, [verified.userId, wallet, assetId, environment]);
    return row ? operationStatus(row, verified.sessionId) : { operationId: null };
  }

  /**
   * Dismiss an abandoned order that was never submitted. Submitted orders are
   * never touched: their signature/attempt evidence must survive.
   */
  async function dismiss(token: string, wallet: string, id: string, identity?: Awaited<ReturnType<Reader["authorize"]>>) {
    const verified = await authorize(token, wallet, identity);
    const [row] = await sql.unsafe<OrderRow[]>(`UPDATE debro_transactions.jupiter_managed_orders SET
      status = 'unavailable', order_error = 'Order dismissed before submission.', updated_at_ms = $1
      WHERE id = $2 AND environment = $5 AND user_id = $3 AND wallet = $4
        AND status IN ('reviewed', 'approved') AND submission_id IS NULL
      RETURNING ${columnList}`, [now(), id, verified.userId, wallet, environment]);
    if (row) return operationStatus(row, verified.sessionId);
    const [existing] = await sql.unsafe<OrderRow[]>(`SELECT ${columnList} FROM debro_transactions.jupiter_managed_orders
      WHERE id = $1 AND environment = $4 AND user_id = $2 AND wallet = $3`,
    [id, verified.userId, wallet, environment]);
    if (!existing) throw new JupiterManagedTradingFailure("Jupiter order is no longer available.", 409);
    if (existing.submission_id !== null) {
      throw new JupiterManagedTradingFailure("A submitted Jupiter order cannot be dismissed.", 409);
    }
    return operationStatus(existing, verified.sessionId);
  }

  return { prepareReview, startSigning, submit, status, current, dismiss };
}
