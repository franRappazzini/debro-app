import type { OrderOptions } from "./jupiter-quote-transport.mts";
import { integer, u64 } from "./amounts.mts";
import { jupiterExpiry, jupiterNetworkCosts, jupiterNoRoute, jupiterRequestId, jupiterResponseObject, normalizeJupiterAmounts, type JupiterQuoteRequest } from "./jupiter-contract.mts";
import { createJupiterQuoteTransport } from "./jupiter-quote-transport.mts";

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
      ...(typeof raw.inUsdValue === "number" && Number.isFinite(raw.inUsdValue) && raw.inUsdValue > 0
        ? { inputValueUsd: raw.inUsdValue } : {}),
      fees: readQuoteFees(raw, request),
      retrievedAt: new Date(retrievedAt).toISOString(),
      expiresAt: expiry === null ? null : new Date(expiry).toISOString(),
      eligibleForExecution: false,
    },
  } as const;
}

export function createJupiterQuoteLoader(transport = createJupiterQuoteTransport(), now = Date.now) {
  const cache = new Map<string, { value: Extract<ReturnType<typeof normalizeQuote>, { kind: "quote" }>; until: number }>();
  return async (request: JupiterQuoteRequest, signal?: AbortSignal, optional = false, options?: OrderOptions) => {
    const name = JSON.stringify([request.inputMint, request.outputMint, request.inputAtoms, options?.slippageBps]);
    const cached = cache.get(name);
    if (!signal?.aborted && cached && cached.until > now()) return cached.value;
    const result = await transport(request, signal, optional, options);
    if (result.kind !== "response") return result;
    const retrievedAt = now();
    try {
      const raw = jupiterResponseObject(result.body);
      if (raw.taker == null && jupiterNoRoute(raw)) return { kind: "no-route" } as const;
      if (result.status !== 200) return { kind: "provider-failure" } as const;
      if (options?.slippageBps !== undefined && raw.slippageBps !== options.slippageBps) return { kind: "malformed-response" } as const;
      const value = normalizeQuote(raw, request, retrievedAt);
      if (value.kind === "quote") {
        if (cache.size >= 128) cache.delete(cache.keys().next().value!);
        cache.set(name, { value, until: Math.min(retrievedAt + 2_000,
          value.quote.expiresAt === null ? Infinity : Date.parse(value.quote.expiresAt)) });
      }
      return value;
    } catch {
      return { kind: "malformed-response" } as const;
    }
  };
}
