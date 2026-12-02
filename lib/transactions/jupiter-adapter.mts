import { env } from "node:process";
import { address, getBase58Decoder, signature } from "@solana/kit";
import { integer, u64 } from "./amounts.mts";
import { normalizeJupiterOrder, type JupiterOrder } from "./jupiter-contract.mts";
import { decodeTransactionBase64, inspectV0Transaction, type WireExpectations } from "./wire.mts";
import { TransactionRepository, type FixtureApproval, type OfflinePreparation, type TransactionOwner } from "./repository.mts";

export interface OrderRequest {
  readonly inputMint: string;
  readonly outputMint: string;
  readonly inputAtoms: string;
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
  readonly mint: string;
  readonly bps: number;
  readonly platformAtoms: string;
  readonly signatureLamports: string;
  readonly priorityLamports: string;
  readonly rentLamports: string;
  readonly sponsored: boolean;
};

type Quote = JupiterOrder & {
  readonly taker: string | null;
  readonly slippageBps: number;
  readonly priceImpactBps: number;
  readonly expiresAt: number | null;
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
  | { readonly kind: "reported-success"; readonly signature: string; readonly slot: string; readonly inputAtoms: string; readonly outputAtoms: string }
  | { readonly kind: "rejected"; readonly code: number }
  | { readonly kind: "ambiguous"; readonly reason: "timeout" | "rate-limited" | "transport" | "response"; readonly signature?: string };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid-response");
  return value as Record<string, unknown>;
}

function publicKey(value: unknown): string {
  if (typeof value !== "string") throw new Error("invalid-address");
  return address(value);
}

function requestId(value: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/u.test(value)) throw new Error("invalid-request-id");
  return value;
}

function timestamp(value: unknown): number {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) {
    throw new Error("invalid-expiry");
  }
  const date = value.slice(0, 10);
  if (new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) throw new Error("invalid-expiry");
  return integer(Date.parse(value), 0);
}

function readFees(raw: Record<string, unknown>, order: JupiterOrder, taker: string | null): OrderFees {
  if (raw.referralAccount != null) throw new Error("referral-not-supported");
  const mint = publicKey(raw.feeMint);
  if (mint !== order.inputMint && mint !== order.outputMint) throw new Error("unexpected-fee-mint");
  const bps = integer(raw.feeBps, 0, 10_000);
  const platform = raw.platformFee == null ? null : object(raw.platformFee);
  const platformAtoms = String(u64(platform?.amount ?? "0"));
  if (platform && (publicKey(platform.feeMint) !== mint)) {
    throw new Error("inconsistent-platform-fee");
  }
  if (platform) integer(platform.feeBps, 0, bps);
  const network = [
    ["signatureFeeLamports", "signatureFeePayer"],
    ["prioritizationFeeLamports", "prioritizationFeePayer"],
    ["rentFeeLamports", "rentFeePayer"],
  ] as const;
  let sponsored = raw.gasless === true;
  if (raw.gasless !== undefined && typeof raw.gasless !== "boolean") throw new Error("invalid-gasless");
  const [signatureLamports, priorityLamports, rentLamports] = network.map(([amountField, payerField]) => {
    const amount = raw[amountField] === undefined && !order.transaction ? 0 : integer(raw[amountField], 0);
    const payer = raw[payerField] == null ? null : publicKey(raw[payerField]);
    if (order.transaction && amount > 0 && !payer) throw new Error("missing-fee-payer");
    if (payer && payer !== taker) sponsored = true;
    return String(amount);
  });
  if (order.transaction && (signatureLamports === "0" || (bps > 0 && !platform))) throw new Error("missing-fee");
  return { mint, bps, platformAtoms, signatureLamports, priorityLamports, rentLamports, sponsored };
}

function readOrder(raw: Record<string, unknown>, request: OrderRequest, now: number): Quote {
  const expiresAt = raw.expireAt === undefined ? null : timestamp(raw.expireAt);
  if (expiresAt !== null && expiresAt <= now) throw new Error("expired-order");
  const order = normalizeJupiterOrder(raw, now);
  requestId(order.requestId);
  const taker = raw.taker == null ? null : publicKey(raw.taker);
  if (order.inputMint !== request.inputMint || order.outputMint !== request.outputMint ||
      u64(order.inputAtoms) !== u64(request.inputAtoms) || taker !== request.taker || raw.swapMode !== "ExactIn") {
    throw new Error("order-mismatch");
  }
  if ((raw.transaction === null) !== (taker === null) || (raw.transaction !== "" && raw.errorCode !== undefined)) {
    throw new Error("unexpected-transaction-availability");
  }
  const slippageBps = integer(raw.slippageBps, 0, request.customSlippageBps ?? request.maxSlippageBps);
  const output = u64(order.outputAtoms);
  const minimum = u64(order.minimumOutputAtoms);
  if (!minimum || minimum < output * BigInt(10_000 - slippageBps) / BigInt(10_000)) throw new Error("invalid-slippage-threshold");
  if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) throw new Error("invalid-price-impact");
  const priceImpactBps = Math.ceil(Math.abs(raw.priceImpact) * 100);
  if (priceImpactBps > request.maxPriceImpactBps) throw new Error("excessive-price-impact");
  const lastValidBlockHeight = raw.lastValidBlockHeight === undefined ? null : String(u64(raw.lastValidBlockHeight));
  const maker = raw.maker === undefined ? null : publicKey(raw.maker);
  const quoteId = raw.quoteId === undefined ? null : requestId(typeof raw.quoteId === "string" ? raw.quoteId : "");
  if (order.transaction && (order.router === "jupiterz" ? !maker || !quoteId || expiresAt === null : !lastValidBlockHeight)) {
    throw new Error("missing-router-lifetime");
  }
  return { ...order, taker, slippageBps, priceImpactBps, expiresAt, lastValidBlockHeight,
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
      const query = new URLSearchParams({ inputMint, outputMint, amount: inputAtoms, swapMode: "ExactIn",
        maxSupportedTransactionVersion: "0" });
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
        const raw = object(response.body);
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
      const id = requestId(order.requestId);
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
          : readExecute(response, signedTransaction, order);
      } catch (error) {
        outcome = { kind: "ambiguous", reason: timeout(error) ? "timeout" : "transport" };
      }
      await repository.recordProviderOutcome(owner, intentId, claim.attemptId, outcome);
      return outcome;
    },
  };
}

function readExecute(response: { status: number; body: unknown }, signedTransaction: string, order: AvailableOrder): ExecuteResult {
  let reportedSignature: string | undefined;
  try {
    const raw = object(response.body);
    if (typeof raw.signature === "string" && raw.signature.length <= 88) {
      const candidate = signature(raw.signature);
      if (candidate === getBase58Decoder().decode(decodeTransactionBase64(signedTransaction).subarray(1, 65))) reportedSignature = candidate;
    }
    if ((response.status === 200 && raw.status === "Failed" || response.status === 400) &&
        raw.signature == null && [-2, -3, -1002, -1003, -1004, -2002].includes(Number(raw.code)) &&
        typeof raw.code === "number") return { kind: "rejected", code: raw.code };
    if (response.status === 200 && raw.status === "Success" && raw.code === 0 && reportedSignature &&
        u64(raw.totalInputAmount) === u64(order.inputAtoms) && u64(raw.totalOutputAmount) >= u64(order.minimumOutputAtoms)) {
      const platform = u64(order.fees.platformAtoms);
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
