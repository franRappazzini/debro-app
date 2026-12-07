import { slippageRequestBps, type SlippageSetting } from "./slippage-settings.mts";
import type { InvestmentReview } from "./repository.mts";
import type { IntentStatus } from "./intent.mts";
import type { TradeSide } from "../../components/ui/buy-sell.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { decimalAmount, minimumScaledUi, mintQuantityRatio, rawAtomsToScaledUi, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import { tokenPrograms } from "../xstocks/catalog.mts";
import { u64 } from "./amounts.mts";

const settlement = walletNetworks.mainnet;

type Instrument = { assetId: string; mint: string; decimals: number; tokenProgram: string };
type QuoteInput = { inputAtoms: string } | { inputQuantity: string };
export type PreviewRequest = { asset: Instrument; direction: TradeSide; input: QuoteInput; slippage?: SlippageSetting };
export type BalanceEvidence = {
  cluster: "mainnet" | "devnet";
  wallet: string;
  mint: string;
  availableAtoms: string;
  verifiedAt: number;
  validUntil: number;
  mintEvidence?: MintAmountEvidence;
};

export function parseInvestmentInput(text: string, side: TradeSide) {
  if (!text) return { kind: "empty" } as const;
  if (text.length > 39 || !/^(?:\d+(?:\.\d*)?|\.\d+)$/u.test(text)) return { kind: "invalid" } as const;
  const [whole, fraction = ""] = text.split(".");
  const integer = whole.replace(/^0+/u, "") || "0";
  const decimal = fraction.replace(/0+$/u, "");
  if (integer.length > 20 || decimal.length > (side === "buy" ? settlement.usdcDecimals : 18) ||
      (integer === "0" && !decimal)) return { kind: "invalid" } as const;
  if (side === "sell") {
    return { kind: "valid", input: { inputQuantity: decimal ? integer + "." + decimal : integer } } as const;
  }
  const inputAtoms = (integer + decimal.padEnd(settlement.usdcDecimals, "0")).replace(/^0+(?=\d)/u, "");
  try {
    u64(inputAtoms);
    return { kind: "valid", input: { inputAtoms } } as const;
  } catch {
    return { kind: "invalid" } as const;
  }
}

export const percentages = [25, 50, 75, 100] as const;
export type Percentage = typeof percentages[number];

export function investmentBalance(
  asset: Instrument, side: TradeSide, wallet: string | null, evidence: BalanceEvidence | undefined, now: number,
) {
  const mint = side === "buy" ? settlement.usdcMint : asset.mint;
  if (!wallet || !evidence || evidence.cluster !== "mainnet" || evidence.wallet !== wallet ||
      evidence.mint !== mint || !(evidence.verifiedAt <= now && now < evidence.validUntil)) return null;
  const scale = evidence.mintEvidence;
  if (side === "sell" && (!scale || scale.cluster !== "mainnet" || scale.mint !== mint ||
      scale.decimals !== asset.decimals || scale.tokenProgram !== asset.tokenProgram)) return null;
  try {
    const available = u64(evidence.availableAtoms);
    const display = (atoms: bigint) => side === "sell" && scale
      ? rawAtomsToScaledUi(String(atoms), scale, now) : decimalAmount(atoms, settlement.usdcDecimals);
    return {
      available,
      display: display(available),
      portion(percent: Percentage) {
        const atoms = available * BigInt(percent) / BigInt(100);
        if (!atoms) return null;
        const text = display(atoms);
        return text === "0" ? null : { text, inputAtoms: String(atoms) };
      },
    };
  } catch {
    return null;
  }
}

const decimalPattern = /^(?:0|[1-9]\d*)(?:\.\d*[1-9])?$/u;
function decimal(value: unknown): string {
  if (typeof value !== "string" || value.length > 100 || !decimalPattern.test(value)) throw new Error("invalid-decimal");
  return value;
}

function units(text: string) {
  const [whole, fraction = ""] = text.split(".");
  return { atoms: BigInt(whole + fraction), divisor: BigInt(10) ** BigInt(fraction.length) };
}

function rationalPrice(numerator: bigint, denominator: bigint) {
  const decimals = 12;
  return decimalAmount((numerator * BigInt(10) ** BigInt(decimals) + denominator / BigInt(2)) / denominator, decimals);
}

function dividedPrice(money: string, quantity: string) {
  const cash = units(money), investment = units(quantity);
  return rationalPrice(cash.atoms * investment.divisor, cash.divisor * investment.atoms);
}

type DisplayTerms = Pick<InvestmentReview["terms"], "network" | "assetMint" | "assetDecimals" | "quantityScale" |
  "direction" | "inputAtoms" | "expectedOutputAtoms" | "minimumOutputAtoms" | "effectivePrice"> & {
    costs: Pick<InvestmentReview["terms"]["costs"], "tradingRateBps" | "userPayableAdditionalLamports">;
  };

/** View data for a server-validated review. Formatting never feeds back into approval. */
export function validatedInvestmentDisplay(review: { terms: DisplayTerms; expiresAt: number }, mint: MintAmountEvidence, now: number) {
  const { terms, expiresAt } = review;
  if (now >= expiresAt || mint.cluster !== terms.network || mint.mint !== terms.assetMint ||
      mint.decimals !== terms.assetDecimals || mint.tokenProgram !== tokenPrograms[1]) throw new Error("investment-review-unavailable");
  const scale = mintQuantityRatio("1", mint, now);
  if (String(scale.numerator) !== terms.quantityScale.numerator || String(scale.denominator) !== terms.quantityScale.denominator) {
    throw new Error("investment-review-mint-changed");
  }
  const buying = terms.direction === "buy";
  const cash = (atoms: string) => decimalAmount(u64(atoms), settlement.usdcDecimals);
  const shares = (atoms: string) => rawAtomsToScaledUi(atoms, mint, now);
  return {
    input: buying ? cash(terms.inputAtoms) : shares(terms.inputAtoms),
    output: buying ? shares(terms.expectedOutputAtoms) : cash(terms.expectedOutputAtoms),
    minimum: buying ? minimumScaledUi(terms.minimumOutputAtoms, mint, now) : cash(terms.minimumOutputAtoms),
    orderPrice: rationalPrice(BigInt(terms.effectivePrice.numerator), BigInt(terms.effectivePrice.denominator)),
    tradingRate: decimalAmount(BigInt(terms.costs.tradingRateBps), 4),
    additionalFees: terms.costs.userPayableAdditionalLamports === "0" ? "0" : null,
    totalSettlement: terms.costs.userPayableAdditionalLamports === "0"
      ? cash(buying ? terms.inputAtoms : terms.expectedOutputAtoms) : null,
    expiresAt,
  };
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid-response");
  return value as Record<string, unknown>;
}

function timestamp(value: unknown) {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  if (!Number.isFinite(time) || new Date(time).toISOString() !== value) throw new Error("invalid-timestamp");
  return time;
}

export type InvestmentQuote = ReturnType<typeof readInvestmentQuote>;

export function readInvestmentQuote(raw: unknown, request: PreviewRequest) {
  const response = object(raw);
  const buying = request.direction === "buy";
  const [inputMint, outputMint] = buying ? [settlement.usdcMint, request.asset.mint] : [request.asset.mint, settlement.usdcMint];
  const inputAtoms = u64(response.inputAtoms), outputAtoms = u64(response.outputAtoms), minimumAtoms = u64(response.minimumOutputAtoms);
  if (response.network !== "solana-mainnet" || response.assetId !== request.asset.assetId || response.direction !== request.direction ||
      response.inputMint !== inputMint || response.outputMint !== outputMint || response.eligibleForExecution !== false ||
      !inputAtoms || !outputAtoms || minimumAtoms > outputAtoms ||
      ("inputAtoms" in request.input ? response.inputAtoms !== request.input.inputAtoms :
        response.requestedInputQuantity !== request.input.inputQuantity)) throw new Error("quote-mismatch");

  const amounts = object(response.displayAmounts);
  const leg = (value: unknown, cash: boolean, atoms: bigint) => {
    const amount = object(value);
    const unscaled = decimalAmount(atoms, cash ? settlement.usdcDecimals : request.asset.decimals);
    if (amount.unit !== (cash ? "native-usdc" : "xstock") || amount.unscaled !== unscaled) throw new Error("invalid-display");
    return cash ? unscaled : decimal(amount.scaledUi);
  };
  const input = leg(amounts.input, buying, inputAtoms);
  const output = leg(amounts.output, !buying, outputAtoms);
  const minimum = leg(amounts.minimumOutput, !buying, minimumAtoms);
  const floor = units(minimum), estimate = units(output);
  if (input === "0" || output === "0" || floor.atoms * estimate.divisor > estimate.atoms * floor.divisor) {
    throw new Error("invalid-display");
  }

  const presentedAt = timestamp(response.displayAsOf);
  const quoteUntil = timestamp(response.displayFreshUntil);
  const mintUntil = timestamp(object(amounts.scaledUiEvidence).verifiedUntil);
  const retrievedAt = timestamp(response.retrievedAt);
  const providerUntil = response.expiresAt === null ? quoteUntil : timestamp(response.expiresAt);
  if (quoteUntil > providerUntil || quoteUntil <= presentedAt || presentedAt < retrievedAt) throw new Error("invalid-expiry");
  const price = dividedPrice(buying ? input : output, buying ? output : input);
  // The indicative fee rate is informative only. It cannot establish an
  // all-in cost, user payment or how an executable order will assess fees.
  const rates = response.fees == null ? {} : object(response.fees);
  const rate = rates.bps;
  const tradingRate = typeof rate === "number" && Number.isInteger(rate) && rate > 0 && rate <= 10_000
    ? decimalAmount(BigInt(rate), 4) : null;
  return {
    assetId: request.asset.assetId, direction: request.direction,
    inputAtoms: String(inputAtoms), outputAtoms: String(outputAtoms), minimumAtoms: String(minimumAtoms),
    input, output, minimum, price, tradingRate, presentedAt, quoteUntil, mintUntil,
  };
}

export function freshInvestmentQuote(quote: InvestmentQuote, now: number) {
  return now < quote.quoteUntil && now < quote.mintUntil;
}

export function investmentTermsChanged(before: InvestmentQuote, after: InvestmentQuote) {
  // Settlement is fixed to native USDC. User-payable costs remain unconfirmed.
  return before.assetId !== after.assetId || before.direction !== after.direction ||
    before.inputAtoms !== after.inputAtoms || before.outputAtoms !== after.outputAtoms || before.minimumAtoms !== after.minimumAtoms ||
    before.input !== after.input || before.output !== after.output || before.minimum !== after.minimum || before.price !== after.price ||
    before.tradingRate !== after.tradingRate;
}

export function exactInputRequest(request: PreviewRequest, quote: InvestmentQuote): PreviewRequest {
  return { ...request, input: { inputAtoms: quote.inputAtoms } };
}

export type QuoteIssue = "sessionExpired" | "rateLimited" | "orderUnavailable" | "nativeFundsRequired" | "providerFailure" | "quoteUnavailable" | "invalidAmount" | "insufficientFunds" | "insufficientQuantity" | "balanceExpired" | "expired";
export type QuoteResult = { quote: InvestmentQuote } | { issue: QuoteIssue; retryAfterMs?: number };

export function createInvestmentQuoteReader(fetchQuote: typeof fetch = (...args) => fetch(...args), now = Date.now) {
  let retryAt = 0;
  return async (request: PreviewRequest, signal: AbortSignal): Promise<QuoteResult> => {
    const requestedAt = now();
    if (requestedAt < retryAt) return { issue: "rateLimited" };
    const search = new URLSearchParams({ assetId: request.asset.assetId, direction: request.direction, ...request.input });
    const slippageBps = slippageRequestBps(request.slippage);
    if (slippageBps !== undefined) search.set("slippageBps", String(slippageBps));
    try {
      const response = await fetchQuote("/api/trading/quote?" + search, { credentials: "same-origin", cache: "no-store", signal });
      if (response.status === 429) {
        const { retryAfterMs } = await response.json().catch(() => ({}));
        if (typeof retryAfterMs === "number" && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
          return { issue: "rateLimited", retryAfterMs };
        }
        retryAt = now() + 60_000;
        return { issue: "rateLimited" };
      }
      if (response.status === 401 || response.status === 403) return { issue: "sessionExpired" };
      if (response.status === 400) return { issue: "invalidAmount" };
      if (!response.ok) {
        const { retryAfterMs } = await response.json().catch(() => ({}));
        return { issue: response.status === 422 ? "orderUnavailable" : "providerFailure",
          ...(typeof retryAfterMs === "number" ? { retryAfterMs } : {}) };
      }
      try {
        const serverQuote = readInvestmentQuote(await response.json(), request);
        // Use the request start to conservatively account for transport time
        // and a browser clock that is behind the server's clock.
        const localDeadline = (deadline: number) => Math.min(deadline, requestedAt + deadline - serverQuote.presentedAt);
        const quote = { ...serverQuote, quoteUntil: localDeadline(serverQuote.quoteUntil), mintUntil: localDeadline(serverQuote.mintUntil) };
        return freshInvestmentQuote(quote, now()) ? { quote } : { issue: "expired", retryAfterMs: 250 };
      } catch {
        return { issue: "quoteUnavailable" };
      }
    } catch {
      return { issue: "providerFailure", retryAfterMs: 450 };
    }
  };
}

/** One request can publish at a time, even when a transport ignores cancellation. */
export function createLatestInvestmentRequest<Request extends PreviewRequest, Result extends QuoteResult>(
  read: (request: Request, signal: AbortSignal) => Promise<Result>,
) {
  let active: AbortController | undefined;
  return {
    cancel() { active?.abort(); active = undefined; },
    async run(request: Request, recover = false) {
      active?.abort();
      const controller = new AbortController();
      active = controller;
      const signal = recover ? AbortSignal.any([controller.signal, AbortSignal.timeout(75_000)]) : controller.signal;
      const deadline = Date.now() + 75_000;
      let result = await read(request, signal);
      const retryAfterMs = "issue" in result ? result.retryAfterMs : undefined;
      if (recover && !signal.aborted && retryAfterMs !== undefined &&
          Number.isFinite(retryAfterMs) && retryAfterMs >= 0 && retryAfterMs <= 61_000 &&
          Date.now() + retryAfterMs + 500 < deadline) {
        await new Promise<void>(resolve => {
          const complete = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", complete);
            resolve();
          };
          const timer = setTimeout(complete, Math.max(100, retryAfterMs));
          signal.addEventListener("abort", complete, { once: true });
        });
        if (!signal.aborted) result = await read(request, signal);
      }
      return active === controller && !controller.signal.aborted ? result : null;
    },

  };
}


/** Only journal states drive the status of a submitted investment. */
export function investmentOperationState(status: IntentStatus | "unavailable") {
  switch (status) {
    case "prepared": return { title: "investment.review" } as const;
    case "signing": return { title: "investment.orderProcessing" } as const;
    case "pending": return { title: "investment.orderPending", detail: "investment.orderPendingDetail" } as const;
    case "finalized": return { title: "investment.orderCompleted" } as const;
    case "failed": return { title: "investment.orderUnsuccessful" } as const;
    case "expired": return { title: "investment.expired" } as const;
    case "unavailable": return { title: "investment.orderUnavailable" } as const;
  }
}
