import { integer, u64 } from "./amounts.mts";
import { jupiterExpiry, jupiterNetworkCosts, jupiterRequestId, jupiterResponseObject, normalizeJupiterAmounts, type JupiterQuoteRequest } from "./jupiter-contract.mts";
import { createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";

const noRoute = /^(?:NO_ROUTES_FOUND|no routes? found|no routes? available|could not find any route|no quote available)\.?$/iu;

function readQuoteFees(raw: Record<string, unknown>, request: JupiterQuoteRequest) {
  const mint = (value: unknown) => {
    if (value == null) return null;
    if (value !== request.inputMint && value !== request.outputMint) throw new Error("unexpected-quote-fee-mint");
    return value;
  };
  const bps = (value: unknown) => value == null ? null : integer(value, 0, 10_000);
  const costs = jupiterNetworkCosts(raw);
  const lamports = (value: number | null) => value === null ? null : String(value);
  if (raw.referralAccount != null || (raw.gasless != null && typeof raw.gasless !== "boolean")) {
    throw new Error("unexpected-quote-fee");
  }
  const feeMint = mint(raw.feeMint);
  const feeBps = bps(raw.feeBps);
  const platform = raw.platformFee == null ? null : jupiterResponseObject(raw.platformFee);
  const platformFee = platform && {
    mint: mint(platform.feeMint),
    bps: bps(platform.feeBps),
    atoms: platform.amount == null ? null : String(u64(platform.amount)),
  };
  if ((platformFee?.mint != null && feeMint != null && platformFee.mint !== feeMint) ||
      (platformFee?.bps != null && feeBps != null && platformFee.bps > feeBps)) throw new Error("inconsistent-platform-fee");
  return {
    mint: feeMint,
    bps: feeBps,
    platformFee,
    signatureLamports: lamports(costs.signature.lamports),
    prioritizationLamports: lamports(costs.priority.lamports),
    rentLamports: lamports(costs.rent.lamports),
    gasless: costs.gasless,
  };
}

function normalizeQuote(raw: Record<string, unknown>, request: JupiterQuoteRequest, retrievedAt: number) {
  if (raw.transaction !== null || raw.taker != null || raw.error != null ||
      raw.errorCode != null || raw.errorMessage != null || raw.swapMode !== "ExactIn" ||
      (raw.transactionVersion != null && raw.transactionVersion !== 0)) throw new Error("unexpected-quote-shape");
  const amounts = normalizeJupiterAmounts(raw);
  if (raw.requestId != null) jupiterRequestId(raw.requestId);
  if (amounts.inputMint !== request.inputMint || amounts.outputMint !== request.outputMint ||
      amounts.inputAtoms !== request.inputAtoms || amounts.outputAtoms === "0") throw new Error("quote-mismatch");

  const slippageBps = integer(raw.slippageBps, 0, 10_000);
  if (BigInt(amounts.minimumOutputAtoms) < BigInt(amounts.outputAtoms) * BigInt(10_000 - slippageBps) / BigInt(10_000)) {
    throw new Error("invalid-quote-threshold");
  }
  if (typeof raw.priceImpact !== "number" || !Number.isFinite(raw.priceImpact)) throw new Error("invalid-price-impact");
  const expiry = raw.expireAt == null ? null : jupiterExpiry(raw.expireAt, amounts.router);
  if (expiry !== null && expiry <= retrievedAt) return { kind: "expired" } as const;
  return {
    kind: "quote",
    quote: {
      ...amounts,
      slippageBps,
      priceImpactPercent: raw.priceImpact,
      fees: readQuoteFees(raw, request),
      retrievedAt: new Date(retrievedAt).toISOString(),
      expiresAt: expiry === null ? null : new Date(expiry).toISOString(),
      eligibleForExecution: false,
    },
  } as const;
}

export function createJupiterQuoteLoader(transport = createJupiterQuoteTransport(), now = Date.now) {
  return async (request: JupiterQuoteRequest) => {
    const result = await transport(request);
    if (result.kind !== "response") return result;
    const retrievedAt = now();
    try {
      const raw = jupiterResponseObject(result.body);
      const message = raw.error ?? raw.errorMessage;
      if ((raw.transaction == null || raw.transaction === "") && raw.taker == null &&
          typeof message === "string" && noRoute.test(message)) return { kind: "no-route" } as const;
      if (result.status !== 200) return { kind: "provider-failure" } as const;
      return normalizeQuote(raw, request, retrievedAt);
    } catch {
      return { kind: "malformed-response" } as const;
    }
  };
}
