import { env } from "node:process";
import type { Identity } from "../auth/identity.mts";
import { verifiedAssets } from "../market-data/verified-assets.mts";
import { createRequestLimit, privateHeaders } from "../portfolio/api.mts";
import { walletNetworks } from "../portfolio/networks.mts";
import { decimalAmount, rawAtomsToScaledUi, type MintAmountEvidence } from "../xstocks/mint-amounts.mts";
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
  if (params.size !== 3 || !assetId || !inputAtoms || (direction !== "buy" && direction !== "sell")) {
    throw new Error("invalid-quote-request");
  }
  const asset = mainnetAssetsById.get(assetId);
  if (!asset || asset.mint === mainnetUsdc || asset.mint === walletNetworks.devnet.usdcMint || !u64(inputAtoms)) {
    throw new Error("invalid-quote-request");
  }
  const [inputMint, outputMint] = direction === "buy" ? [mainnetUsdc, asset.mint] : [asset.mint, mainnetUsdc];
  return { assetId, direction, inputMint, outputMint, inputAtoms };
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

function quoteDisplay(quote: IndicativeQuote, asset: (typeof verifiedAssets)[number], evidence: MintAmountEvidence | undefined, now: number) {
  const inputIsUsdc = quote.inputMint === mainnetUsdc;
  const xstockAtoms = inputIsUsdc ? quote.outputAtoms : quote.inputAtoms;
  let scaledUi = null;
  let scaledMinimum = null;
  let scaledUiEvidence = null;
  if (evidence?.scaled && evidence.cluster === "mainnet" && evidence.mint === asset.mint &&
      evidence.decimals === asset.decimals && evidence.tokenProgram === asset.tokenProgram) {
    try {
      const scaled = rawAtomsToScaledUi(xstockAtoms, evidence, now);
      scaledMinimum = inputIsUsdc ? rawAtomsToScaledUi(quote.minimumOutputAtoms, evidence, now) : null;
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
      let params;
      try {
        params = parseXStockQuoteRequest(new URL(request.url).searchParams);
      } catch {
        return json({ error: "invalid_request" }, 400);
      }

      const result = await load(params);
      if (identity.expiresAt * 1_000 <= now()) return json({ error: "unauthorized" }, 401);
      switch (result.kind) {
        case "quote": {
          const asset = mainnetAssetsById.get(params.assetId)!;
          const evidence = await readMints?.(asset).catch(() => undefined);
          const presentedAt = now();
          if (identity.expiresAt * 1_000 <= presentedAt) return json({ error: "unauthorized" }, 401);
          const { quote } = result;
          const displayFreshUntil = quote.expiresAt === null
            ? Date.parse(quote.retrievedAt) + displayAgeMs : Date.parse(quote.expiresAt);
          if (displayFreshUntil <= presentedAt) return json({ error: "quote_unavailable" }, 422);
          return json({ network: "solana-mainnet", assetId: params.assetId, direction: params.direction, ...quote,
            displayFreshUntil: new Date(displayFreshUntil).toISOString(),
            displayAmounts: quoteDisplay(quote, asset, evidence?.xstock, presentedAt) }, 200);
        }
        case "no-route":
          return json({ error: "quote_unavailable" }, 422);
        case "rate-limited":
          return json({ error: "rate_limited" }, 429);
        case "malformed-response":
          return json({ error: "quote_service_unavailable" }, 502);
        case "timeout":
          return json({ error: "quote_service_unavailable" }, 504);
        default:
          return json({ error: "quote_service_unavailable" }, 503);
      }
    } catch {
      return json({ error: "quote_service_unavailable" }, 503);
    }
  };
}
