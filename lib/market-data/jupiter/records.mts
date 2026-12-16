import type { MarketBatchEntry } from "../observation-cache.mts";
import type { MintIdentity } from "../../xstocks/mint-amounts.mts";

const maxMarketBodyBytes = 1_048_576;
const priceNumber = Symbol("Jupiter price number");

export type JupiterPrice = {
  identity: MintIdentity;
  provider: "jupiter";
  schema: "price-v3";
  /** Original JSON decimal, in USD per undocumented provider token unit. */
  usdPrice: string;
  priceBasis: "unverified";
  change24hPercent: number | null;
  liquidityUsd: number;
  blockId: number | null;
  mintCreatedAt: number;
};

type TokenRecord = {
  identity: MintIdentity;
  provider: "jupiter";
  schema: "tokens-v2";
  recordUpdatedAt: number | null;
};

export type JupiterTokenMetadata = TokenRecord & {
  name: string | null;
  symbol: string | null;
  iconUrl: string | null;
};

export type JupiterTokenStatistics = TokenRecord & {
  tokenMarketCapUsd: number | null;
  tokenFullyDilutedValuationUsd: number | null;
  tokenLiquidityUsd: number | null;
  numBuys24h: number | null;
  numSells24h: number | null;
  numTraders24h: number | null;
};

export type JupiterToken = { metadata: JupiterTokenMetadata; statistics: JupiterTokenStatistics };
export type ParsedMarketRow<T> =
  | Omit<Extract<MarketBatchEntry<T>, { kind: "observed" }>, "retrievedAt" | "observedAt">
  | Exclude<MarketBatchEntry<T>, { kind: "observed" }>;

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegative(value: unknown): number | null {
  const parsed = finite(value);
  return parsed !== null && parsed >= 0 ? parsed : null;
}

function natural(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function timestamp(value: unknown): number | null {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) return null;
  const utc = Date.parse(value);
  const calendarDate = new Date(value.slice(0, 10) + "T00:00:00Z");
  return natural(utc) !== null && !Number.isNaN(calendarDate.getTime()) &&
    calendarDate.toISOString().slice(0, 10) === value.slice(0, 10) ? utc : null;
}

function displayText(value: unknown): string | null {
  return typeof value === "string" && value.length <= 200 && value.trim() && !/[\x00-\x1F\x7F]/u.test(value)
    ? value.trim() : null;
}

function iconUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 2_048) return null;
  const url = URL.parse(value);
  return url?.protocol === "https:" && !url.username && !url.password ? url.href : null;
}

/** Bound the decoded body as well as any advertised length. */
export async function readMarketBody(response: Response): Promise<string> {
  if (Number(response.headers.get("content-length")) > maxMarketBodyBytes || !response.body) {
    throw new Error("invalid-market-body");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let body = "";
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return body + decoder.decode();
      size += value.byteLength;
      if (size > maxMarketBodyBytes) throw new Error("invalid-market-body");
      body += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
}

/** JSON.parse alone cannot distinguish duplicate keys in Price V3's mint-keyed object. */
function duplicateMintKeys(body: string): Set<string> {
  const duplicates = new Set<string>();
  const seen = new Set<string>();
  let depth = 0;
  for (const token of body.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}\[\]]/gu)) {
    const value = token[0];
    if (value === "{" || value === "[") depth++;
    else if (value === "}" || value === "]") depth--;
    else if (depth === 1 && value.endsWith(":")) {
      const key: string = JSON.parse(value.slice(0, -1));
      if (seen.has(key)) duplicates.add(key);
      else seen.add(key);
    }
  }
  return duplicates;
}

export function parsePriceRows(body: string, requested: ReadonlyMap<string, MintIdentity>) {
  const rows = record(JSON.parse(body, (key, value: unknown, context?: { source?: string }) => {
    if (key === "usdPrice" && typeof value === "number" && Number.isFinite(value) && value > 0 &&
        typeof context?.source === "string" && context.source.length <= 512) {
      return { [priceNumber]: context.source };
    }
    return value;
  }));
  if (!rows) throw new Error("invalid-price-envelope");
  const duplicates = duplicateMintKeys(body);
  const hasUnexpectedRows = Object.keys(rows).some(mint => !requested.has(mint));
  const results = new Map<string, ParsedMarketRow<JupiterPrice>>();
  // Header receipt time is attached by the admitted transport in the adapter.
  for (const [mint, identity] of requested) {
    if (!Object.hasOwn(rows, mint)) {
      results.set(mint, { kind: hasUnexpectedRows ? "unavailable" : "omitted" });
      continue;
    }
    const row = record(rows[mint]);
    const exactPrice = record(row?.usdPrice) as { [priceNumber]?: string } | null;
    const blockId = natural(row?.blockId);
    const mintCreatedAt = timestamp(row?.createdAt);
    const change24hPercent = finite(row?.priceChange24h);
    const liquidityUsd = nonNegative(row?.liquidity);
    if (duplicates.has(mint) || !row || !exactPrice?.[priceNumber] || row.decimals !== identity.decimals ||
        (row.tokenProgram !== undefined && row.tokenProgram !== identity.tokenProgram) ||
        (row.blockId !== null && blockId === null) ||
        (row.priceChange24h !== null && change24hPercent === null) ||
        mintCreatedAt === null || liquidityUsd === null) {
      results.set(mint, { kind: "unavailable" });
      continue;
    }
    results.set(mint, {
      kind: "observed", order: blockId ?? undefined,
      partial: blockId === null || change24hPercent === null,
      value: {
        identity, provider: "jupiter", schema: "price-v3", usdPrice: exactPrice[priceNumber],
        priceBasis: "unverified", change24hPercent, liquidityUsd, blockId, mintCreatedAt,
      },
    });
  }
  return results;
}

export function parseTokenRows(body: string, requested: ReadonlyMap<string, MintIdentity>) {
  const rows: unknown = JSON.parse(body);
  if (!Array.isArray(rows)) throw new Error("invalid-tokens-envelope");
  const matched = new Map<string, Record<string, unknown> | null>();
  let hasUnexpectedRows = false;
  for (const candidate of rows as unknown[]) {
    const row = record(candidate);
    if (!row || typeof row.id !== "string" || !requested.has(row.id)) {
      hasUnexpectedRows = true;
      continue;
    }
    matched.set(row.id, matched.has(row.id) ? null : row);
  }

  const results = new Map<string, ParsedMarketRow<JupiterToken>>();
  for (const [mint, identity] of requested) {
    if (!matched.has(mint)) {
      results.set(mint, { kind: hasUnexpectedRows ? "unavailable" : "omitted" });
      continue;
    }
    const row = matched.get(mint);
    if (!row || row.decimals !== identity.decimals || row.tokenProgram !== identity.tokenProgram) {
      results.set(mint, { kind: "unavailable" });
      continue;
    }
    const recordUpdatedAt = timestamp(row.updatedAt);
    const common = { identity, provider: "jupiter", schema: "tokens-v2", recordUpdatedAt } as const;
    const stats24h = record(row.stats24h);
    results.set(mint, {
      kind: "observed", order: recordUpdatedAt ?? undefined,
      value: {
        metadata: { ...common, name: displayText(row.name), symbol: displayText(row.symbol), iconUrl: iconUrl(row.icon) },
        statistics: {
          ...common,
          tokenMarketCapUsd: nonNegative(row.mcap),
          tokenFullyDilutedValuationUsd: nonNegative(row.fdv),
          tokenLiquidityUsd: nonNegative(row.liquidity),
          numBuys24h: natural(stats24h?.numBuys),
          numSells24h: natural(stats24h?.numSells),
          numTraders24h: natural(stats24h?.numTraders),
        },
      },
    });
  }
  return results;
}
