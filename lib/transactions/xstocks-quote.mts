import { readSlippageSetting, slippageRequestBps } from "./slippage-settings.mts";
import { env } from "node:process";
import type { Identity } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { decimalAmount, investmentUiToRawAtoms, minimumScaledUi, rawAtomsToScaledUi, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
import { u64 } from "./amounts.mts";
import { createJupiterQuoteLoader } from "./jupiter-quote.mts";
import type { createQuoteMintReader } from "./quote-mints.mts";

const mainnetUsdc = walletNetworks.mainnet.usdcMint;
// This snapshot is verified against issuer Mainnet identities and Mainnet mint accounts.
const mainnetAssetsById = new Map(verifiedAssets.map(asset => [asset.assetId, asset]));

export function parseXStockQuoteRequest(params: URLSearchParams) {
  const assetId = params.get("assetId");
  const direction = params.get("direction");
  const inputAtoms = params.get("inputAtoms");
  const slippageValue = params.get("slippageBps");
  const slippage = readSlippageSetting(slippageValue === null ? undefined : { mode: "custom", bps: Number(slippageValue) });
  if (slippageValue !== null && !/^[0-9]+$/u.test(slippageValue)) throw new Error("invalid-quote-request");
  if (params.size !== (slippageValue === null ? 3 : 4) || !assetId || !inputAtoms || (direction !== "buy" && direction !== "sell")) {
    throw new Error("invalid-quote-request");
  }
  const asset = mainnetAssetsById.get(assetId);
  if (!asset || asset.mint === mainnetUsdc || asset.mint === walletNetworks.devnet.usdcMint || !u64(inputAtoms)) {
    throw new Error("invalid-quote-request");
  }
  const [inputMint, outputMint] = direction === "buy" ? [mainnetUsdc, asset.mint] : [asset.mint, mainnetUsdc];
  return { assetId, direction, inputMint, outputMint, inputAtoms, ...(slippage.mode === "custom" ? { slippage } : {}) };
}

const defaultDisplayAgeMs = 15_000;

export function indicativeQuoteDisplayAge(value = env.JUPITER_QUOTE_DISPLAY_TTL_MS) {
  if (value === undefined || !/^[0-9]{4,5}$/u.test(value)) return defaultDisplayAgeMs;
  const age = Number(value);
  return age >= 5_000 && age <= 60_000 ? age : defaultDisplayAgeMs;
}

function amountForDisplay(atoms: string, nativeUsdc: boolean, xstockDecimals: number, scaledUi: string | null) {
  const decimals = nativeUsdc ? walletNetworks.mainnet.usdcDecimals : xstockDecimals;
  return {
    unit: nativeUsdc ? "native-usdc" : "xstock",
    unscaled: decimalAmount(u64(atoms), decimals),
    scaledUi: nativeUsdc ? null : scaledUi,
  };
}

type IndicativeQuote = Extract<Awaited<ReturnType<ReturnType<typeof createJupiterQuoteLoader>>>, { kind: "quote" }>["quote"];

function matchesMint(asset: (typeof verifiedAssets)[number], evidence: MintAmountEvidence | undefined): evidence is MintAmountEvidence {
  return evidence?.cluster === "mainnet" && evidence.mint === asset.mint &&
    evidence.decimals === asset.decimals && evidence.tokenProgram === asset.tokenProgram;
}

function quoteDisplay(quote: IndicativeQuote, asset: (typeof verifiedAssets)[number], evidence: MintAmountEvidence | undefined, now: number) {
  const inputIsUsdc = quote.inputMint === mainnetUsdc;
  const xstockAtoms = inputIsUsdc ? quote.outputAtoms : quote.inputAtoms;
  let scaledUi = null;
  let scaledMinimum = null;
  let scaledUiEvidence = null;
  if (matchesMint(asset, evidence)) {
    try {
      const scaled = rawAtomsToScaledUi(xstockAtoms, evidence, now);
      scaledMinimum = inputIsUsdc ? minimumScaledUi(quote.minimumOutputAtoms, evidence, now) : null;
      scaledUi = scaled;
      scaledUiEvidence = { slot: String(evidence.clock.slot), clockUnixTimestamp: String(evidence.clock.unixTimestamp),
        verifiedUntil: new Date(evidence.validUntil).toISOString() };
    } catch {
      // The raw quote and unscaled units are useful even if scaled display is unavailable.
    }
  }
  return {
    input: amountForDisplay(quote.inputAtoms, inputIsUsdc, asset.decimals, scaledUi),
    output: amountForDisplay(quote.outputAtoms, !inputIsUsdc, asset.decimals, scaledUi),
    minimumOutput: amountForDisplay(quote.minimumOutputAtoms, !inputIsUsdc, asset.decimals, scaledMinimum),
    scaledUiEvidence,
  };
}

export function createXStockQuoteHandler({
  verify,
  load = createJupiterQuoteLoader(),
  allow = createRequestLimit(),
  now = Date.now,
  readMints,
  displayAgeMs = indicativeQuoteDisplayAge(),
}: {
  verify: (token: string | undefined) => Promise<Identity | null>;
  load?: ReturnType<typeof createJupiterQuoteLoader>;
  allow?: (userId: string) => boolean;
  now?: () => number;
  readMints?: ReturnType<typeof createQuoteMintReader>;
  displayAgeMs?: number;
}) {
  return async (request: Request, cookieToken?: string) => {
    const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
    if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405);
    const authorization = request.headers.get("authorization");
    const token = authorization === null ? cookieToken : /^Bearer ([^\s]+)$/u.exec(authorization)?.[1];
    try {
      const identity = await verify(token);
      if (!identity || identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      if (!allow(identity.userId)) return json({ error: "rate_limited" }, 429);
      const search = new URL(request.url).searchParams;
      const requestedInputQuantity = search.get("inputQuantity");
      let params;
      try {
        if (requestedInputQuantity !== null) {
          if (search.size !== (search.has("slippageBps") ? 4 : 3) || search.get("direction") !== "sell" ||
              search.getAll("inputQuantity").length !== 1 || search.has("inputAtoms") ||
              !/^(?:0|[1-9][0-9]{0,19})(?:\.[0-9]{1,18})?$/u.test(requestedInputQuantity) ||
              !/[1-9]/u.test(requestedInputQuantity)) throw new Error("invalid-quote-request");
          search.delete("inputQuantity");
          search.set("inputAtoms", "1");
        }
        params = parseXStockQuoteRequest(search);
      } catch {
        return json({ error: "invalid_request" }, 400);
      }
      const asset = mainnetAssetsById.get(params.assetId)!;
      let evidence: Awaited<ReturnType<ReturnType<typeof createQuoteMintReader>>> | undefined;
      if (requestedInputQuantity !== null) {
        evidence = await readMints?.(asset).catch(() => undefined);
        const verifiedAt = now();
        if (identity.expiresAt * 1_000 <= verifiedAt) return json({ error: "unauthorized" }, 401);
        if (!matchesMint(asset, evidence?.xstock) || verifiedAt < evidence.xstock.clock.observedAt ||
            verifiedAt >= evidence.xstock.validUntil) return json({ error: "quote_service_unavailable" }, 503);
        try {
          params.inputAtoms = investmentUiToRawAtoms(requestedInputQuantity, evidence.xstock, verifiedAt);
          if (params.inputAtoms === "0") return json({ error: "invalid_amount" }, 400);
        } catch {
          return json({ error: "invalid_amount" }, 400);
        }
      }

      const result = await load(params, request.signal, false, { slippageBps: slippageRequestBps(params.slippage) });
      if (identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      const retryAfterMs = "retryAt" in result && result.retryAt !== undefined ? Math.max(100, result.retryAt - now()) : undefined;
      switch (result.kind) {
        case "quote": {
          evidence ??= await readMints?.(asset).catch(() => undefined);
          const presentedAt = now();
          if (identity.expiresAt * 1_000 <= presentedAt) return json({ error: "unauthorized" }, 401);
          const { quote } = result;
          const displayFreshUntil = quote.expiresAt === null
            ? Date.parse(quote.retrievedAt) + displayAgeMs : Date.parse(quote.expiresAt);
          if (displayFreshUntil <= presentedAt) return json({ error: "quote_unavailable", retryAfterMs: 250 }, 422);
          const displayAmounts = quoteDisplay(quote, asset, evidence?.xstock, presentedAt);
          if (requestedInputQuantity !== null && !displayAmounts.scaledUiEvidence) {
            return json({ error: "quote_service_unavailable" }, 503);
          }
          const { inputMint, outputMint, inputAtoms, outputAtoms, minimumOutputAtoms, slippageBps,
            priceImpactPercent, fees, retrievedAt, expiresAt, eligibleForExecution } = quote;
          return json({ ...(requestedInputQuantity === null ? {} : { requestedInputQuantity }), network: "solana-mainnet", assetId: params.assetId, direction: params.direction,
            inputMint, outputMint, inputAtoms, outputAtoms, minimumOutputAtoms, slippageBps, priceImpactPercent, fees,
            retrievedAt, expiresAt, eligibleForExecution,
            displayFreshUntil: new Date(displayFreshUntil).toISOString(),
            displayAsOf: new Date(presentedAt).toISOString(), displayAmounts }, 200);
        }
        case "expired":
        case "no-route":
          return json({ error: "quote_unavailable", retryAfterMs: 450 }, 422);
        case "rate-limited":
          return json({ error: "rate_limited", retryAfterMs }, 429);
        case "malformed-response":
          return json({ error: "quote_service_unavailable" }, 502);
        case "timeout":
          return json({ error: "quote_service_unavailable", retryAfterMs }, 504);
        default:
          return json({ error: "quote_service_unavailable", retryAfterMs }, 503);
      }
    } catch {
      return json({ error: "quote_service_unavailable" }, 503);
    }
  };
}
