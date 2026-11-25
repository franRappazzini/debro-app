import { isAddress } from "@solana/kit";

export type Asset = {
  id: string; issuerId: string; ticker: string; name: string; underlying: string; exchange: string | null;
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
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/u.test(ticker) || typeof asset.isTradingHalted !== "boolean" || !Array.isArray(asset.deployments)) throw new Error("Invalid asset");
  const underlying = asset.underlying == null ? null : object(asset.underlying);
  const exchange = underlying?.exchange == null ? null : object(underlying.exchange);
  const deployments = asset.deployments.map(object).filter(deployment => deployment.network === "Solana");
  // Ambiguous deployments are never guessed; stablecoin decimals/programs are NOT xStock fields.
  const deployment = deployments.length === 1 ? deployments[0] : null;
  const mint = typeof deployment?.address === "string" && isAddress(deployment.address) && deployment.chainId == null ? deployment.address : null;
  return {
    id: ticker.toLowerCase(), issuerId: text(asset.id), ticker, name: text(asset.name), description: text(asset.description, true),
    underlying: underlying ? text(underlying.symbol) : "", exchange: exchange ? text(exchange.abbreviation) : null,
    type: underlying?.type === "Equity" ? "stock" : underlying?.type === "ETF" ? "etf" : null,
    logo: logoUrl(asset.logo), tokenIsin: text(asset.isin, true), underlyingIsin: optionalText(underlying?.isin),
    priceUsd: null, change: null, mint, decimals: null, tokenProgram: null,
    verification: "unavailable", halted: asset.isTradingHalted,
  };
}
// Group by the issuer's stable ID before mint verification or downstream work.
// Retain a complete first record; never merge identities from separate records.
export function deduplicateAssets(nodes: readonly unknown[]): Asset[] {
  const groups = new Map<string, Record<string, unknown>[]>();
  for (const node of nodes) {
    const record = object(node), id = text(record.id);
    const group = groups.get(id) ?? [];
    group.push(record); groups.set(id, group);
  }
  function identity(record: Record<string, unknown>) {
    const underlying = record.underlying == null ? null : object(record.underlying);
    if (!Array.isArray(record.deployments)) throw new Error("Invalid deployments");
    const deployments = record.deployments.map(object).filter(d => d.network === "Solana")
      .map(d => JSON.stringify([d.address, d.chainId ?? null])).sort();
    return JSON.stringify([record.symbol, record.isin, underlying?.symbol ?? null,
      underlying?.isin ?? null, underlying?.currency ?? null, deployments]);
  }
  const assets: Asset[] = [];
  for (const group of groups.values()) {
    try {
      const first = group[0], key = identity(first);
      // A changed mint, ticker or security identity quarantines this asset only.
      if (group.some(record => identity(record) !== key)) continue;
      assets.push({ ...parseAsset(first), halted: group.some(record => record.isTradingHalted !== false) });
    } catch (error) {
      if (group.length === 1) throw error;
      // Malformed duplicate identity is also a conflict, not a catalog outage.
    }
  }
  const symbols = new Map<string, number>(), mints = new Map<string, number>();
  for (const asset of assets) {
    symbols.set(asset.id, (symbols.get(asset.id) ?? 0) + 1);
    if (asset.mint) mints.set(asset.mint, (mints.get(asset.mint) ?? 0) + 1);
  }
  // Different issuer IDs sharing a route symbol/mint are ambiguous: omit both.
  return assets.filter(asset => symbols.get(asset.id) === 1 && (!asset.mint || mints.get(asset.mint) === 1));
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
export function createCatalogClient({ environment, fetcher = fetch, verifyMints, now = Date.now }: {
  environment: keyof typeof endpoints; fetcher?: typeof fetch;
  verifyMints: (mints: readonly string[]) => Promise<readonly (MintInfo | null)[]>; now?: () => number;
}) {
  if (environment !== "development" && environment !== "stage") throw new Error("Unsupported xStocks environment");
  let previous: Catalog | undefined, pending: Promise<Catalog> | undefined, retryAt = 0;
  function failure(): Catalog {
    if (previous?.fetchedAt != null && now() - previous.fetchedAt <= staleMs) return { ...previous, status: "stale" };
    return { status: "error", assets: [], fetchedAt: null, environment, cluster: "devnet" };
  }
  async function refresh(): Promise<Catalog> {
    try {
      const nodes: unknown[] = [];
      const signal = AbortSignal.timeout(15_000);
      for (let page = 0; ; page++) {
        if (page >= 50) throw new Error("Catalog exceeds bounded pagination");
        const response = await fetcher(`${endpoints[environment]}/public/assets?network=Solana&page=${page}&pageSize=100`, {
          headers: { Accept: "application/json" }, cache: "no-store", redirect: "error", signal,
        });
        if (!response.ok) throw new Error("xStocks unavailable");
        const payload = object(await response.json()), pagination = object(payload.page);
        if (!Array.isArray(payload.nodes) || payload.nodes.length > 100 || pagination.currentPage !== page || typeof pagination.hasNextPage !== "boolean") throw new Error("Invalid page");
        nodes.push(...payload.nodes);
        if (!pagination.hasNextPage) break;
        if (!payload.nodes.length) throw new Error("Empty intermediate page");
      }
      const assets = deduplicateAssets(nodes);
      const mints = assets.flatMap(asset => asset.mint ? [asset.mint] : []);
      const infos = await verifyMints(mints);
      if (infos.length !== mints.length) throw new Error("Incomplete verification");
      const verified = new Map(mints.map((mint, i) => [mint, infos[i]]));
      const result: Catalog = { status: "fresh", assets: assets.map(asset => {
        const info = asset.mint ? verified.get(asset.mint) : null;
        return info ? { ...asset, ...info, verification: "verified" } : asset;
      }), fetchedAt: now(), environment, cluster: "devnet" };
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
