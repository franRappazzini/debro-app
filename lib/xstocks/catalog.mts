import { isAddress } from "@solana/kit";

export type Asset = {
  id: string; ticker: string; name: string; underlying: string; exchange: string | null;
  type: "stock" | "etf" | null; logo: string | null; priceUsd: number | null; change: null;
  tokenIsin: string; underlyingIsin: string | null; description: string;
  mint: string | null; decimals: number | null; tokenProgram: string | null;
  verification: "verified" | "unavailable"; halted: boolean;
};
export type Catalog = {
  status: "fresh" | "stale" | "error"; assets: readonly Asset[]; fetchedAt: number | null;
  environment: "development" | "stage"; cluster: "devnet";
};
export const endpoints = {
  development: "https://api.dev.backed.fi/api/v2",
  stage: "https://api.stage.backed.fi/api/v2",
} as const;
export function catalogEnvironment(value: string | undefined): keyof typeof endpoints {
  if (value === undefined) return "stage";
  if (value !== "development" && value !== "stage") throw new Error("Unsupported xStocks environment");
  return value;
}
export const tokenPrograms = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
] as const;
export type MintInfo = { decimals: number; tokenProgram: string };
export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid object");
  return value as Record<string, unknown>;
}
function text(value: unknown, allowEmpty = false): string {
  if (typeof value !== "string" || value.length > 10_000 || (!allowEmpty && !value.trim())) throw new Error("Invalid text");
  return value;
}
function optionalText(value: unknown) { return value == null ? null : text(value, true); }
function logoUrl(value: unknown) {
  if (value == null || value === "") return null;
  const url = new URL(text(value));
  return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
}
export function parseAsset(value: unknown): Asset {
  const asset = object(value);
  const ticker = text(asset.symbol);
  if (!/^[a-zA-Z0-9-]{1,64}$/u.test(ticker) || typeof asset.isTradingHalted !== "boolean" || !Array.isArray(asset.deployments)) throw new Error("Invalid asset");
  const underlying = asset.underlying == null ? null : object(asset.underlying);
  const exchange = underlying?.exchange == null ? null : object(underlying.exchange);
  const deployments = asset.deployments.map(object).filter(deployment => deployment.network === "Solana");
  // Ambiguous deployments are never guessed; stablecoin decimals/programs are NOT xStock fields.
  const deployment = deployments.length === 1 ? deployments[0] : null;
  const mint = typeof deployment?.address === "string" && isAddress(deployment.address) && deployment.chainId == null ? deployment.address : null;
  return {
    id: ticker.toLowerCase(), ticker, name: text(asset.name), description: text(asset.description, true),
    underlying: underlying ? text(underlying.symbol) : "", exchange: exchange ? text(exchange.abbreviation) : null,
    type: underlying?.type === "Equity" ? "stock" : underlying?.type === "ETF" ? "etf" : null,
    logo: logoUrl(asset.logo), tokenIsin: text(asset.isin, true), underlyingIsin: optionalText(underlying?.isin),
    priceUsd: null, change: null, mint, decimals: null, tokenProgram: null,
    verification: "unavailable", halted: asset.isTradingHalted,
  };
}
export function parseMint(value: unknown): MintInfo | null {
  try {
    const account = object(value), data = object(account.data), parsed = object(data.parsed), info = object(parsed.info);
    const space = typeof data.space === "bigint" ? Number(data.space) : data.space;
    if (!tokenPrograms.some(program => program === account.owner) || account.executable !== false || parsed.type !== "mint" ||
        data.program !== (account.owner === tokenPrograms[0] ? "spl-token" : "spl-token-2022") ||
        typeof space !== "number" || !Number.isSafeInteger(space) || space < 82 || (account.owner === tokenPrograms[0] && space !== 82) ||
        info.isInitialized !== true || typeof info.decimals !== "number" || !Number.isInteger(info.decimals) || info.decimals < 0 || info.decimals > 255) return null;
    return { decimals: info.decimals, tokenProgram: String(account.owner) };
  } catch { return null; }
}

// Development-only display policy. No cached metadata can authorize a transaction.
export const freshMs = 60_000, staleMs = 300_000, retryMs = 30_000;
export function createCatalogClient({ environment, fetcher = fetch, verifyMints, loadPrices, now = Date.now }: {
  environment: keyof typeof endpoints; fetcher?: typeof fetch;
  verifyMints: (mints: readonly string[]) => Promise<readonly (MintInfo | null)[]>;
  loadPrices?: (assets: readonly Asset[]) => Promise<readonly (number | null)[]>; now?: () => number;
}) {
  if (environment !== "development" && environment !== "stage") throw new Error("Unsupported xStocks environment");
  let previous: Catalog | undefined, pending: Promise<Catalog> | undefined, retryAt = 0;
  function failure(): Catalog {
    if (previous?.fetchedAt != null && now() - previous.fetchedAt <= staleMs) return { ...previous, status: "stale" };
    return { status: "error", assets: [], fetchedAt: null, environment, cluster: "devnet" };
  }
  async function refresh(): Promise<Catalog> {
    try {
      const assets: Asset[] = [], seen = new Map<string, Asset>();
      const signal = AbortSignal.timeout(15_000);
      for (let page = 0; ; page++) {
        if (page >= 50) throw new Error("Catalog exceeds bounded pagination");
        const response = await fetcher(`${endpoints[environment]}/public/assets?network=Solana&page=${page}&pageSize=100`, {
          headers: { Accept: "application/json" }, cache: "no-store", redirect: "error", signal,
        });
        if (!response.ok) throw new Error("xStocks unavailable");
        const payload = object(await response.json()), pagination = object(payload.page);
        if (!Array.isArray(payload.nodes) || payload.nodes.length > 100 || pagination.currentPage !== page || typeof pagination.hasNextPage !== "boolean") throw new Error("Invalid page");
        for (const node of payload.nodes) {
          const asset = parseAsset(node);
          const prior = seen.get(asset.id);
          if (prior) {
            // Stage can repeat the same deployment across pages. Keep one verified
            // identity, but never silently merge conflicting token identities.
            if (prior.ticker !== asset.ticker || prior.mint !== asset.mint ||
                prior.tokenIsin !== asset.tokenIsin || prior.underlyingIsin !== asset.underlyingIsin)
              throw new Error("Conflicting asset identity");
            continue;
          }
          seen.set(asset.id, asset); assets.push(asset);
        }
        if (!pagination.hasNextPage) break;
        if (!payload.nodes.length) throw new Error("Empty intermediate page");
      }
      const mints = assets.flatMap(asset => asset.mint ? [asset.mint] : []);
      if (new Set(mints).size !== mints.length) throw new Error("Duplicate mint");
      const infos = await verifyMints(mints);
      if (infos.length !== mints.length) throw new Error("Incomplete verification");
      const verified = new Map(mints.map((mint, i) => [mint, infos[i]]));
      let enriched = assets.map(asset => {
        const info = asset.mint ? verified.get(asset.mint) : null;
        return info ? { ...asset, ...info, verification: "verified" as const } : asset;
      });
      // Indicative USD quotes are optional display data, never part of mint
      // verification. A quote endpoint failure cannot poison issuer metadata.
      if (loadPrices) {
        try {
          const quotes = await loadPrices(enriched);
          if (quotes.length === enriched.length) enriched = enriched.map((asset, i) => {
            const quote = quotes[i];
            return { ...asset, priceUsd: asset.verification === "verified" &&
              typeof quote === "number" && Number.isFinite(quote) && quote > 0 ? quote : null };
          });
        } catch { /* All quotes remain unavailable. */ }
      }
      const result: Catalog = { status: "fresh", assets: enriched, fetchedAt: now(), environment, cluster: "devnet" };
      previous = result;
      return result;
    } catch {
      // Do not expose upstream bodies, URLs/credentials or unvalidated partial pages.
      retryAt = now() + retryMs;
      return failure();
    }
  }
  return async function getCatalog(): Promise<Catalog> {
    if (previous?.fetchedAt != null && now() - previous.fetchedAt < freshMs) return previous;
    if (now() < retryAt) return failure();
    if (!pending) pending = refresh().finally(() => { pending = undefined; });
    return pending;
  };
}
