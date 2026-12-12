import { env } from "node:process";
import { address, signature } from "@solana/kit";
// Minimal interface for the RPC subset we need. Using unknown avoids branded-type contravariance issues.
type StatusLookupRpc = unknown;
import { integer, u64 } from "./amounts.mts";
import { exactInOrderParams, jupiterNetworkCosts, jupiterPayer, jupiterRequestId, jupiterResponseObject, normalizeJupiterOrder, type JupiterOrder, type JupiterQuoteRequest } from "./jupiter-contract.mts";
import { readJupiterJson } from "./jupiter-quote-transport.mts";
import { inspectV0Transaction, type WireExpectations } from "./wire.mts";
import { TransactionRepository, type FixtureApproval, type OfflinePreparation, type TransactionOwner } from "./repository.mts";

export interface OrderRequest extends JupiterQuoteRequest {
  readonly taker: string | null;
  readonly maxSlippageBps: number;
  readonly customSlippageBps?: number;
  readonly maxPriceImpactBps: number;
}

type HttpRequest = {
  readonly path: string;
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: AbortSignal;
};

export type OfflineJupiterTransport = (request: HttpRequest) => Promise<{
  readonly status: number;
  readonly body: unknown;
}>;

type OrderFees = {
  readonly mint: string | null;
  readonly bps: number | null;
  readonly platformAtoms: string | null;
  readonly signatureLamports: string | null;
  readonly priorityLamports: string | null;
  readonly rentLamports: string | null;
  readonly signaturePayer: string | null;
  readonly priorityPayer: string | null;
  readonly rentPayer: string | null;
  readonly gasless: boolean | null;
  readonly sponsored: boolean;
};

type Quote = JupiterOrder & {
  readonly taker: string | null;
  readonly slippageBps: number;
  readonly priceImpactBps: number;
  readonly lastValidBlockHeight: string | null;
  readonly fees: OrderFees;
  readonly maker: string | null;
  readonly quoteId: string | null;
};

export type AvailableOrder = Quote & { readonly transaction: string; readonly taker: string };
type Inspection = Awaited<ReturnType<typeof inspectV0Transaction>>;
export type OrderResult =
  | { readonly kind: "transaction"; readonly order: AvailableOrder; readonly inspection: Inspection }
  | { readonly kind: "quote-only"; readonly order: Quote }
  | { readonly kind: "unavailable"; readonly order: Quote; readonly code: number }
  | { readonly kind: "rate-limited" | "timeout" | "provider-failure" | "malformed-response" | "expired" };

export type ExecuteResult =
  | { readonly kind: "reported-success"; readonly signature: string; readonly slot: string;
      readonly inputAtoms?: string; readonly outputAtoms?: string }
  | { readonly kind: "rejected"; readonly code: number; readonly message: string }
  | { readonly kind: "ambiguous"; readonly reason: "timeout" | "rate-limited" | "transport" | "response"; readonly signature?: string };

function publicKey(value: unknown): string {
  if (typeof value !== "string") throw new Error("invalid-address");
  return address(value);
}

function readFees(raw: Record<string, unknown>, order: JupiterOrder, taker: string | null): OrderFees {
  if (raw.referralAccount != null || raw.referralFee != null || raw.payer != null) throw new Error("unsupported-integrator-configuration");
  const mint = jupiterPayer(raw.feeMint);
  if (mint !== null && mint !== order.inputMint && mint !== order.outputMint) throw new Error("unexpected-fee-mint");
  const bps = raw.feeBps == null ? null : integer(raw.feeBps, 0, 10_000);
  const platform = raw.platformFee == null ? null : jupiterResponseObject(raw.platformFee);
  const platformMint = jupiterPayer(platform?.feeMint);
  const platformAtoms = platform?.amount == null ? null : String(u64(platform.amount));
  if ((platformMint && (platformMint !== order.inputMint && platformMint !== order.outputMint || mint && platformMint !== mint)) ||
      (platformAtoms !== null && (!mint || !platformMint))) {
    throw new Error("inconsistent-platform-fee");
  }
  if (platform?.feeBps != null) integer(platform.feeBps, 0, bps ?? 10_000);
  const { signature, priority, rent, gasless } = jupiterNetworkCosts(raw);
  const costs = [signature, priority, rent];
  if (order.transaction && costs.some(cost => cost.lamports !== null && cost.lamports > 0 && !cost.payer)) {
    throw new Error("missing-fee-payer");
  }
  const amount = (value: number | null) => value === null ? null : String(value);
  return { mint, bps, platformAtoms, signatureLamports: amount(signature.lamports),
    priorityLamports: amount(priority.lamports), rentLamports: amount(rent.lamports),
    signaturePayer: signature.payer, priorityPayer: priority.payer, rentPayer: rent.payer, gasless,
    sponsored: gasless === true || costs.some(cost => cost.payer !== null && cost.payer !== taker) };
}

function readOrder(raw: Record<string, unknown>, request: OrderRequest, now: number): Quote {
  const order = normalizeJupiterOrder(raw, now);
  const taker = raw.taker == null ? null : publicKey(raw.taker);
  if (order.inputMint !== request.inputMint || order.outputMint !== request.outputMint ||
      u64(order.inputAtoms) !== u64(request.inputAtoms) || taker !== request.taker || raw.swapMode !== "ExactIn") {
    throw new Error("order-mismatch");
  }
  if ((raw.transaction === null) !== (taker === null) || (raw.transaction !== "" && (raw.errorCode != null || raw.error != null || raw.errorMessage != null))) {
    throw new Error("unexpected-transaction-availability");
  }
  const slippageBps = integer(raw.slippageBps, 0, request.customSlippageBps ?? request.maxSlippageBps);
  const output = u64(order.outputAtoms);
  const minimum = u64(order.minimumOutputAtoms);
  if (!minimum || minimum < output * BigInt(10_000 - slippageBps) / BigInt(10_000)) throw new Error("invalid-slippage-threshold");
  if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) throw new Error("invalid-price-impact");
  const priceImpactBps = Math.ceil(Math.abs(raw.priceImpact) * 100);
  if (priceImpactBps > request.maxPriceImpactBps) throw new Error("excessive-price-impact");
  const lastValidBlockHeight = raw.lastValidBlockHeight == null ? null : String(u64(raw.lastValidBlockHeight));
  const maker = jupiterPayer(raw.maker);
  const quoteId = raw.quoteId == null ? null : jupiterRequestId(raw.quoteId);
  if (order.transaction && (order.router === "jupiterz" ? !maker || !quoteId || order.expiresAt === null : !lastValidBlockHeight)) {
    throw new Error("missing-router-lifetime");
  }
  return { ...order, taker, slippageBps, priceImpactBps, lastValidBlockHeight,
    maker, quoteId, fees: readFees(raw, order, taker) };
}

function timeout(error: unknown) {
  return error instanceof Error && ["TimeoutError", "AbortError"].includes(error.name);
}

/** Node-only, fixture-injected contract. There is no HTTP client or application call site. */
export function createOfflineJupiterAdapter(transport: OfflineJupiterTransport, timeoutMs = 5_000) {
  if (typeof window !== "undefined") throw new Error("jupiter-server-only");
  integer(timeoutMs, 1, 60_000);
  async function exchange(request: Omit<HttpRequest, "signal">) {
    const controller = new AbortController();
    const reason = new DOMException("Jupiter fixture deadline exceeded", "TimeoutError");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort(reason);
        reject(reason);
      }, timeoutMs);
    });
    try {
      return await Promise.race([deadline, transport({ ...request, signal: controller.signal })]);
    } finally {
      clearTimeout(timer);
    }
  }

  function headers() {
    const key = env.JUPITER_API_KEY;
    if (!key?.trim()) throw new Error("missing-jupiter-api-key");
    return { "x-api-key": key };
  }

  return {
    async order(request: OrderRequest, now: number, expectedWire?: WireExpectations): Promise<OrderResult> {
      const { inputMint, outputMint, inputAtoms, taker, maxSlippageBps, maxPriceImpactBps } = request;
      integer(now, 0);
      integer(maxSlippageBps, 0, 10_000);
      integer(maxPriceImpactBps, 0, 10_000);
      if (publicKey(inputMint) === publicKey(outputMint) || !u64(inputAtoms)) throw new Error("invalid-order-request");
      const query = exactInOrderParams(request);
      if (request.customSlippageBps !== undefined) {
        query.set("slippageBps", String(integer(request.customSlippageBps, 0, maxSlippageBps)));
      }
      if (taker !== null) query.set("taker", publicKey(taker));
      const requestHeaders = headers();
      let response;
      try {
        response = await exchange({ method: "GET", path: "/swap/v2/order?" + query, headers: requestHeaders });
      } catch (error) {
        return { kind: timeout(error) ? "timeout" : "provider-failure" };
      }
      if (response.status === 429) return { kind: "rate-limited" };
      if (response.status !== 200) return { kind: "provider-failure" };
      try {
        const raw = jupiterResponseObject(response.body);
        const order = readOrder(raw, request, now);
        if (raw.transaction === "") return { kind: "unavailable", order, code: integer(raw.errorCode, 1) };
        if (order.transaction === null) return { kind: "quote-only", order };
        if (!order.taker || !expectedWire) throw new Error("missing-wire-evidence");
        const inspection = await inspectV0Transaction(order.transaction, expectedWire);
        if (!inspection.signers.some(signer => signer === order.taker)) throw new Error("missing-taker-signature-slot");
        if (order.router === "jupiterz" && !inspection.signers.some(signer => signer === order.maker && signer !== order.taker)) {
          throw new Error("missing-maker-signature-slot");
        }
        return { kind: "transaction", order: { ...order, taker: order.taker, transaction: order.transaction }, inspection };
      } catch (error) {
        return { kind: error instanceof Error && error.message === "expired-order" ? "expired" : "malformed-response" };
      }
    },

    async executeFixture(input: {
      readonly repository: TransactionRepository;
      readonly owner: TransactionOwner;
      readonly intentId: string;
      readonly approval: FixtureApproval;
      readonly preparation: OfflinePreparation;
      readonly signedTransaction: string;
    }): Promise<ExecuteResult> {
      const { repository, intentId, signedTransaction } = input;
      const { owner, approval, preparation } = structuredClone({
        owner: input.owner, approval: input.approval, preparation: input.preparation,
      });
      if (!(repository instanceof TransactionRepository)) throw new Error("missing-transaction-repository");
      const { order } = preparation.result;
      const id = jupiterRequestId(order.requestId);
      const requestHeaders = { ...headers(), "content-type": "application/json" };
      const body = JSON.stringify({ signedTransaction, requestId: id,
        ...(order.lastValidBlockHeight === null ? {} : { lastValidBlockHeight: order.lastValidBlockHeight }) });

      // Claim validates fresh economic evidence, the persisted approval and the
      // exact signed packet. The pending row and signature commit before dispatch.
      const claim = await repository.claimSubmission(owner, intentId, approval, preparation, signedTransaction);
      if (!claim.attemptId) throw new Error("missing-submission-attempt");
      if (repository.now() >= claim.intent.expiresAt) throw new Error("expired-transaction-evidence");
      let outcome: ExecuteResult;
      try {
        const response = await exchange({ method: "POST", path: "/swap/v2/execute", headers: requestHeaders, body });
        outcome = response.status === 429 ? { kind: "ambiguous", reason: "rate-limited" }
          : readExecute(response, claim.signature, order, Boolean(claim.approval));
      } catch (error) {
        outcome = { kind: "ambiguous", reason: timeout(error) ? "timeout" : "transport" };
      }
      await repository.recordProviderOutcome(owner, intentId, claim.attemptId, outcome);
      return outcome;
    },
  };
}

function readExecute(response: { status: number; body: unknown }, knownSignature: string | null, order: AvailableOrder, sponsoredFixture: boolean): ExecuteResult {
  let reportedSignature: string | undefined;
  try {
    const raw = jupiterResponseObject(response.body);
    if (typeof raw.signature === "string" && raw.signature.length <= 88) {
      const candidate = signature(raw.signature);
      if (knownSignature === null || candidate === knownSignature) reportedSignature = candidate;
    }
    if ((response.status === 200 && raw.status === "Failed" || response.status === 400) &&
        raw.signature == null && [-2, -3, -1002, -1003, -1004, -2002].includes(Number(raw.code)) &&
        typeof raw.code === "number") return { kind: "rejected", code: raw.code,
          message: typeof raw.error === "string" ? raw.error : `Jupiter could not execute this order (code ${raw.code}).` };
    if (response.status === 200 && raw.status === "Success" && raw.code === 0 && reportedSignature &&
        u64(raw.totalInputAmount) === u64(order.inputAtoms) && u64(raw.totalOutputAmount) >= u64(order.minimumOutputAtoms)) {
      const platform = u64(sponsoredFixture ? "0" : order.fees.platformAtoms);
      const inputFee = order.fees.mint === order.inputMint ? platform : BigInt(0);
      const outputFee = order.fees.mint === order.outputMint ? platform : BigInt(0);
      if (u64(raw.inputAmountResult) + inputFee !== u64(raw.totalInputAmount) ||
          u64(raw.outputAmountResult) !== u64(raw.totalOutputAmount) + outputFee) {
        throw new Error("inconsistent-execute-amounts");
      }
      return { kind: "reported-success", signature: reportedSignature, slot: String(u64(raw.slot)),
        inputAtoms: String(u64(raw.totalInputAmount)), outputAtoms: String(u64(raw.totalOutputAmount)) };
    }
  } catch {
    // After submission even a malformed body can hide a landed transaction.
  }
  return { kind: "ambiguous", reason: "response", ...(reportedSignature ? { signature: reportedSignature } : {}) };
}

/**
 * Look up a transaction by signature via Solana RPC's getSignatureStatuses.
 * Returns the execution result if the transaction is finalized on-chain, or null if not found.
 * Note: For sponsored transactions, the user's signature may not be the transaction ID.
 * This lookup only works when the provided signature IS the transaction ID.
 */
export function createJupiterStatusLookup(rpc: StatusLookupRpc, fetcher: typeof fetch = fetch) {
  if (typeof window !== "undefined") throw new Error("jupiter-server-only");
  const rpcClient = rpc as { getSignatureStatuses: (signatures: string[], options: { searchTransactionHistory: boolean }) => { send: () => Promise<{ readonly value: ReadonlyArray<{ err: unknown; confirmationStatus: string | null; slot: bigint } | null> }> } };
  return async (sig: string): Promise<ExecuteResult | null> => {
    try {
      const result = await rpcClient.getSignatureStatuses([sig], { searchTransactionHistory: true }).send();
      const status = result.value[0];
      if (!status) return null;
      if (status.err) {
        const code = typeof status.err === "object" && status.err !== null && "InstructionError" in status.err
          ? -1 : -1;
        return { kind: "rejected", code,
          message: `Transaction failed on-chain: ${JSON.stringify(status.err)}` };
      }
      if (status.confirmationStatus === "finalized" || status.confirmationStatus === "confirmed") {
        // The RPC status proves the signature landed; it does not provide the
        // executed token amounts, so they stay absent rather than fabricated.
        return { kind: "reported-success", signature: sig, slot: String(status.slot) };
      }
    } catch {
      // Ignore lookup failures
    }
    return null;
  };
}

/** Dispatch once after a committed claim. Every provider response is correlation evidence. */
export function createManagedJupiterExecute(apiKey: string, fetcher: typeof fetch = fetch) {
  if (typeof window !== "undefined") throw new Error("jupiter-server-only");
  return async (input: {
    requestId: string; signedTransaction: string; lastValidBlockHeight: string | null;
    inputAtoms: string; outputAtoms: string; minimumOutputAtoms?: string;
  }): Promise<ExecuteResult> => {
    const requestId = jupiterRequestId(input.requestId);
    const fields = input.lastValidBlockHeight === null ? {} : { lastValidBlockHeight: String(u64(input.lastValidBlockHeight)) };
    const signal = AbortSignal.timeout(30_000);
    let reportedSignature: string | undefined;
    let received = false;
    let limited = false;
    try {
      const response = await fetcher("https://api.jup.ag/swap/v2/execute", {
        method: "POST", redirect: "error", cache: "no-store", signal,
        headers: { "x-api-key": apiKey, "content-type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ signedTransaction: input.signedTransaction, requestId, ...fields }),
      });
      received = true;
      limited = response.status === 429;
      const raw = jupiterResponseObject(await readJupiterJson(response));
      if (typeof raw.signature === "string" && raw.signature.length <= 88) reportedSignature = signature(raw.signature);
      if ((response.status === 200 && raw.status === "Failed" || response.status === 400) &&
          typeof raw.code === "number" && Number.isSafeInteger(raw.code)) {
        const message = typeof raw.error === "string"
          ? raw.error.replace(/[\u0000-\u001f\u007f]/gu, " ").trim().slice(0, 400)
          : "";
        return { kind: "rejected", code: raw.code,
          message: message || `Jupiter could not execute this order (code ${raw.code}).` };
      }
      if (response.status === 200 && raw.status === "Success" && raw.code === 0 && reportedSignature &&
          u64(raw.totalInputAmount) === u64(input.inputAtoms) && (input.minimumOutputAtoms === undefined
            ? u64(raw.totalOutputAmount) === u64(input.outputAtoms) : u64(raw.totalOutputAmount) >= u64(input.minimumOutputAtoms))) {
        return { kind: "reported-success", signature: reportedSignature, slot: String(u64(raw.slot)),
          inputAtoms: input.inputAtoms, outputAtoms: String(u64(raw.totalOutputAmount)) };
      }
    } catch {
      // A missing or malformed response can follow a successful dispatch.
    }
    return { kind: "ambiguous", reason: limited ? "rate-limited" : signal.aborted ? "timeout" : received ? "response" : "transport",
      ...(reportedSignature ? { signature: reportedSignature } : {}) };
  };
}
