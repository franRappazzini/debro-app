import { walletNetworks } from "../../portfolio/networks.mts";
import { SOL_FEE_MINT } from "../../transactions/jupiter-economics.mts";
import { tokenPrograms } from "../../xstocks/catalog.mts";
import type { MintIdentity } from "../../xstocks/mint-amounts.mts";
import {
  createMarketObservationCache, marketObservationPolicies, type MarketBatchEntry,
  type MarketObservationResult,
} from "../observation-cache.mts";
import { verifiedCatalog } from "../verified-catalog.mts";
import {
  parsePriceRows, parseTokenRows, readMarketBody,
  type JupiterPrice, type JupiterToken, type ParsedMarketRow,
} from "./records.mts";

const network = "solana-mainnet";
const mainnet = walletNetworks.mainnet;
const admittedMints: readonly MintIdentity[] = [
  ...verifiedCatalog.map(({ mint, decimals, tokenProgram }): MintIdentity =>
    ({ cluster: mainnet.cluster, mint, decimals, tokenProgram })),
  { cluster: mainnet.cluster, mint: SOL_FEE_MINT, decimals: 9, tokenProgram: tokenPrograms[0] },
  { cluster: mainnet.cluster, mint: mainnet.usdcMint, decimals: mainnet.usdcDecimals, tokenProgram: mainnet.usdcProgram },
];
const byMint = new Map(admittedMints.map(identity => [identity.mint, identity]));

type AdmittedGet = <T>(
  url: URL, signal: AbortSignal, parse: (response: Response) => Promise<T>,
) => Promise<{ kind: "ok"; value: T; retrievedAt: number } | { kind: "unavailable" }>;

function received<T>(rows: ReadonlyMap<string, ParsedMarketRow<T>>, retrievedAt: number,
  providerTime: (value: T) => number | null): ReadonlyMap<string, MarketBatchEntry<T>> {
  const result = new Map<string, MarketBatchEntry<T>>();
  for (const [mint, row] of rows) {
    if (row.kind !== "observed") result.set(mint, row.kind === "omitted" ? { ...row, retrievedAt } : row);
    else {
      const reportedTime = providerTime(row.value);
      result.set(mint, reportedTime !== null && reportedTime > retrievedAt ? { kind: "unavailable" } : {
        ...row, retrievedAt, observedAt: null,
      });
    }
  }
  return result;
}

function tokenProjection<T>(
  rows: readonly MarketObservationResult<JupiterToken>[],
  select: (value: JupiterToken) => { value: T; fields: readonly unknown[] },
) {
  const result = new Map<string, MarketBatchEntry<T>>();
  for (const row of rows) {
    if (row.status !== "fresh") {
      result.set(row.mint, row.status === "unavailable" && row.reason === "omitted"
        ? { kind: "omitted", retrievedAt: row.retrievedAt } : { kind: "unavailable" });
      continue;
    }
    const { value, fields } = select(row.observation.value);
    result.set(row.mint, fields.every(field => field === null) ? { kind: "unavailable" }
      : { ...row.observation, value, partial: fields.some(field => field === null) });
  }
  return result;
}

function exactMintSelection(mints: readonly string[]) {
  return new Map(mints.map(mint => [mint, byMint.get(mint)!]));
}

type AdapterResult<T> = MarketObservationResult<T> | { mint: string; status: "unavailable"; reason: "unverified-mint" };

function withAdmittedMints<T>(read: (mints: readonly string[], signal?: AbortSignal) => Promise<MarketObservationResult<T>[]>) {
  return async (mints: readonly string[], signal?: AbortSignal): Promise<AdapterResult<T>[]> => {
    signal?.throwIfAborted();
    const unique = [...new Set(mints)];
    const found = new Map((await read(unique.filter(mint => byMint.has(mint)), signal)).map(row => [row.mint, row]));
    return unique.map(mint => found.get(mint) ?? { mint, status: "unavailable", reason: "unverified-mint" });
  };
}

/** The only caller is the dormant server-only boundary or an offline fixture. */
export function createJupiterMarketAdapters({ get, now = Date.now }: { get: AdmittedGet; now?: () => number }) {
  const price = createMarketObservationCache({
    scope: { provider: "jupiter", schema: "price-v3", network, dataset: "price", priceBasis: "unverified" },
    policy: marketObservationPolicies.price,
    now,
    load: async (mints, signal) => {
      const url = new URL("https://api.jup.ag/price/v3");
      url.searchParams.set("ids", mints.join(","));
      const selected = exactMintSelection(mints);
      const response = await get(url, signal, async payload => parsePriceRows(await readMarketBody(payload), selected));
      return response.kind === "ok" ? received(response.value, response.retrievedAt, (price: JupiterPrice) => price.mintCreatedAt) : new Map();
    },
  });

  // Share the overlapping Tokens requests even though metadata and stats have
  // different retention. Projections retain the original receipt time.
  const tokenRecords = createMarketObservationCache({
    scope: { provider: "jupiter", schema: "tokens-v2", network, dataset: "record", priceBasis: "none" },
    policy: marketObservationPolicies.stats,
    now,
    load: async (mints, signal) => {
      const url = new URL("https://api.jup.ag/tokens/v2/search");
      url.searchParams.set("query", mints.join(","));
      const selected = exactMintSelection(mints);
      const response = await get(url, signal, async payload => parseTokenRows(await readMarketBody(payload), selected));
      return response.kind === "ok" ? received(response.value, response.retrievedAt, (token: JupiterToken) => token.metadata.recordUpdatedAt) : new Map();
    },
  });

  const metadata = createMarketObservationCache({
    scope: { provider: "jupiter", schema: "tokens-v2", network, dataset: "metadata", priceBasis: "none" },
    policy: marketObservationPolicies.metadata,
    now,
    load: async (mints, signal) => tokenProjection(await tokenRecords.read(mints, signal), ({ metadata }) =>
      ({ value: metadata, fields: [metadata.name, metadata.symbol, metadata.iconUrl] })),
  });
  const statistics = createMarketObservationCache({
    scope: { provider: "jupiter", schema: "tokens-v2", network, dataset: "statistics", priceBasis: "none" },
    policy: marketObservationPolicies.stats,
    now,
    load: async (mints, signal) => tokenProjection(await tokenRecords.read(mints, signal), ({ statistics }) => ({
      value: statistics,
      fields: [
        statistics.tokenMarketCapUsd, statistics.tokenFullyDilutedValuationUsd, statistics.tokenLiquidityUsd,
        statistics.numBuys24h, statistics.numSells24h, statistics.numTraders24h,
      ],
    })),
  });

  return { price: withAdmittedMints(price.read), metadata: withAdmittedMints(metadata.read), statistics: withAdmittedMints(statistics.read) };
}
