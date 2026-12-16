import { setTimeout as wait } from "node:timers/promises";
import { verifiedCatalog } from "../lib/market-data/verified-catalog.mts";
import { parsePriceRows, parseTokenRows, readMarketBody, type JupiterPrice } from "../lib/market-data/jupiter/records.mts";
import { exactJupiterIndicativeValue, type VerifiedPriceBasis } from "../lib/market-data/jupiter/valuation.mts";
import { walletNetworks } from "../lib/portfolio/networks.mts";
import { SOL_FEE_MINT } from "../lib/transactions/jupiter-economics.mts";
import { readJupiterRateHeaders } from "../lib/transactions/jupiter-request-coordinator.mts";
import { tokenPrograms } from "../lib/xstocks/catalog.mts";
import type { MintAmountEvidence, MintIdentity } from "../lib/xstocks/mint-amounts.mts";
import { attestDevelopmentMainnet } from "./attest-development-mainnet.mts";

const mainnet = walletNetworks.mainnet;
const references = { SOL: SOL_FEE_MINT, USDC: mainnet.usdcMint } as const;
const universe: MintIdentity[] = [
  ...verifiedCatalog.map(({ mint, decimals, tokenProgram }) => ({ cluster: mainnet.cluster, mint, decimals, tokenProgram })),
  { cluster: mainnet.cluster, mint: references.SOL, decimals: 9, tokenProgram: tokenPrograms[0] },
  { cluster: mainnet.cluster, mint: references.USDC, decimals: mainnet.usdcDecimals, tokenProgram: mainnet.usdcProgram },
];

function planRequests() {
  if (verifiedCatalog.length !== 108 || new Set(universe.map(asset => asset.mint)).size !== 110) {
    throw new Error("unexpected-verified-universe");
  }
  return ([
    { dataset: "price-v3", path: "/price/v3", parameter: "ids", size: 50 },
    { dataset: "tokens-v2", path: "/tokens/v2/search", parameter: "query", size: 100 },
  ] as const).flatMap(({ dataset, path, parameter, size }) =>
    Array.from({ length: Math.ceil(universe.length / size) }, (_, index) => {
      const mints = universe.slice(index * size, (index + 1) * size).map(identity => [identity.mint, identity] as const);
      const url = new URL(path, "https://api.jup.ag");
      url.searchParams.set(parameter, mints.map(([mint]) => mint).join(","));
      return { dataset, url, requested: new Map(mints) };
    }));
}

type ChainEvidence = {
  // The caller independently established the provider reference mapping and
  // observed the matching event on Mainnet. Mint creation is never price age.
  observation?: { blockId: number; observedAt: number };
  basis?: VerifiedPriceBasis;
  quantity?: MintAmountEvidence;
};

export function summarizePriceEvidence(price: JupiterPrice, retrievedAt: number, evaluationAt: number,
  maximumObservationAgeMs: number, evidence?: ChainEvidence) {
  const observation = evidence?.observation;
  const observedAt = price.blockId !== null && observation?.blockId === price.blockId &&
    Number.isSafeInteger(observation.observedAt) && observation.observedAt > 0 && observation.observedAt <= retrievedAt
    ? observation.observedAt : null;
  const observationAgeMs = observedAt === null ? null : evaluationAt - observedAt;
  const recency = observationAgeMs === null || observationAgeMs < 0 ? "unverified" :
    observationAgeMs < maximumObservationAgeMs ? "recent-at-evaluation" : "stale-at-evaluation";
  const basis = evidence?.basis;
  const quantity = evidence?.quantity;
  const compatible = recency === "recent-at-evaluation" && basis && quantity && basis.observedAt === observedAt &&
    exactJupiterIndicativeValue({ price: { value: price, kind: "observed", retrievedAt, observedAt, partial: false },
      atoms: "1", quantityEvidence: quantity, basis, now: evaluationAt });
  return {
    blockId: price.blockId, retrievedAt, observedAt, observationAgeMs, recency,
    priceBasis: compatible ? basis.kind : "unverified",
    change24hAvailable: price.change24hPercent !== null,
  } as const;
}

type ValidationOptions = {
  key: string;
  expiresAt: number;
  spacingMs: number;
  evidence?: ReadonlyMap<string, ChainEvidence>;
  maximumObservationAgeMs?: number;
  signal?: AbortSignal;
  fetcher: typeof fetch;
  now?: () => number;
  delay?: (ms: number, signal: AbortSignal) => Promise<unknown>;
};

export async function validateDevelopmentJupiter({ key, expiresAt, spacingMs, evidence,
  maximumObservationAgeMs, signal: caller, fetcher, now = Date.now,
  delay = (ms, signal) => wait(ms, undefined, { signal }),
}: ValidationOptions) {
  const started = now();
  if (!key.trim() || !Number.isSafeInteger(spacingMs) || spacingMs < 2_000 || spacingMs > 10_000 ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= started ||
      (evidence && (!maximumObservationAgeMs || !Number.isSafeInteger(maximumObservationAgeMs) || maximumObservationAgeMs < 1))) {
    return { status: "authorization-required", attempts: 0 } as const;
  }
  const deadline = Math.min(expiresAt, started + 60_000);
  const timeout = AbortSignal.timeout(deadline - started);
  const signal = caller ? AbortSignal.any([timeout, caller]) : timeout;
  const prices = new Map<string, { price: JupiterPrice; retrievedAt: number }>();
  const results = [];
  let attempts = 0;
  try {
    for (const { dataset, url, requested } of planRequests()) {
      if (attempts) await delay(spacingMs, signal);
      signal.throwIfAborted();
      const remaining = deadline - now();
      if (remaining <= 0) return { status: "deadline", attempts } as const;
      attempts++;
      const response = await fetcher(url, {
        method: "GET", redirect: "error", cache: "no-store", headers: { "x-api-key": key },
        signal: AbortSignal.any([signal, AbortSignal.timeout(Math.min(6_000, remaining))]),
      });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 429) {
          const received = now();
          const { retryAt, resetAt } = readJupiterRateHeaders(response.headers, received, 429);
          return { status: "rate-limited", attempts,
            retryNotBefore: Math.max(received + 60_000, retryAt ?? 0, resetAt ?? 0) } as const;
        }
        return { status: [401, 403].includes(response.status) ? "provider-denied" : "provider-unavailable", attempts } as const;
      }
      try {
        const body = await readMarketBody(response);
        const retrievedAt = now();
        if (retrievedAt >= deadline) return { status: "deadline", attempts } as const;
        const parsed = dataset === "price-v3" ? parsePriceRows(body, requested) : parseTokenRows(body, requested);
        const summary = { matched: 0, omitted: [] as string[], invalid: [] as string[] };
        for (const [mint, row] of parsed) {
          if (row.kind === "observed") {
            summary.matched++;
            if ("usdPrice" in row.value) prices.set(mint, { price: row.value, retrievedAt });
          } else if (row.kind === "omitted") summary.omitted.push(mint);
          else summary.invalid.push(mint);
        }
        results.push({ dataset, requested: requested.size, retrievedAt, ...summary });
      } catch {
        return { status: "invalid-response", attempts } as const;
      } finally {
        void response.body?.cancel().catch(() => {});
      }
    }
  } catch {
    return { status: signal.aborted ? "deadline-or-cancelled" : "provider-unavailable", attempts } as const;
  }
  const evaluatedAt = now();
  return { status: "complete", attempts, evaluatedAt, results, references: {
    SOL: prices.has(references.SOL) ? "observed" : "unavailable",
    USDC: prices.has(references.USDC) ? "observed" : "unavailable",
  }, prices: [...prices].map(([mint, { price, retrievedAt }]) => ({ mint,
    ...summarizePriceEvidence(price, retrievedAt, evaluatedAt, maximumObservationAgeMs ?? 0, evidence?.get(mint)),
  })) } as const;
}

async function main(args: string[], env: NodeJS.ProcessEnv) {
  if (args.length === 0) return { status: "offline-plan", mints: universe.length,
    batches: planRequests().map(batch => ({ dataset: batch.dataset, mints: batch.requested.size })) };
  // The capabilities stay disabled during this single operator pass. A shared
  // coordinator would need an explicitly integrated admission path first.
  const strategy = env.DEBRO_VALIDATION_QUOTA_STRATEGY;
  const expiresAt = Date.parse(env.DEBRO_VALIDATION_EXPIRES_AT ?? "");
  if (args.length !== 1 || args[0] !== "--live" || env.DEBRO_VALIDATION_OWNER_APPROVED !== "true" ||
      env.DEBRO_VALIDATION_PROVIDER_RIGHTS !== "sanitized-internal-evidence" || !env.JUPITER_API_KEY?.trim() ||
      !["provider-independent", "exclusive-drained"].includes(strategy ?? "") ||
      !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return { status: "authorization-required" };
  if ((await attestDevelopmentMainnet(env)).status !== "verified") return { status: "runtime-unverified" };
  return validateDevelopmentJupiter({ key: env.JUPITER_API_KEY, expiresAt, fetcher: fetch,
    spacingMs: Number(env.DEBRO_VALIDATION_SPACING_MS ?? "2000") });
}

if (import.meta.main) {
  const result = await main(process.argv.slice(2), process.env).catch(() => ({ status: "failed" }));
  console.log(JSON.stringify(result));
  if (!["offline-plan", "complete"].includes(result.status)) process.exitCode = 1;
}
