import { address } from "@solana/kit";
import { env } from "node:process";
import { exactInOrderParams, type JupiterQuoteRequest, type JupiterRouter } from "./jupiter-contract.mts";

const orderUrl = "https://api.jup.ag/swap/v2/order";
const maxResponseBytes = 128 * 1024;
const deadlineMs = 5_000;
type OrderOptions = { slippageBps?: number; excludeRouter?: JupiterRouter };

export async function readJupiterJson(response: Response): Promise<unknown> {
  if (!response.body) throw new Error("missing-jupiter-body");
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    if (Number(response.headers.get("content-length")) > maxResponseBytes) throw new Error("jupiter-body-too-large");
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxResponseBytes) throw new Error("jupiter-body-too-large");
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function createOrderGet({
  fetcher = fetch,
  apiKey = () => env.JUPITER_API_KEY,
}: { fetcher?: typeof fetch; apiKey?: () => string | undefined } = {}) {
  if (typeof window !== "undefined") throw new Error("jupiter-server-only");
  return async (request: JupiterQuoteRequest, taker?: string, options?: "metis" | "jupiterz" | OrderOptions) => {
    const key = apiKey()?.trim();
    if (!key) return { kind: "missing-credentials" } as const;

    const url = new URL(orderUrl);
    const params = exactInOrderParams(request);
    if (taker !== undefined) params.set("taker", taker);
    if (typeof options === "string") {
      params.set("excludeRouters", ["metis", "jupiterz", "dflow", "okx"].filter(router => router !== options).join(","));
    } else {
      if (options?.slippageBps !== undefined) params.set("slippageBps", String(options.slippageBps));
      if (options?.excludeRouter) params.set("excludeRouters", options.excludeRouter);
    }
    url.search = params.toString();
    const signal = AbortSignal.timeout(deadlineMs);
    try {
      const response = await fetcher(url, {
        method: "GET",
        headers: { "x-api-key": key, Accept: "application/json" },
        redirect: "error",
        cache: "no-store",
        signal,
      });
      if (response.status !== 200 && response.status !== 400) {
        void response.body?.cancel().catch(() => {});
        return { kind: response.status === 429 ? "rate-limited" : "provider-failure", status: response.status } as const;
      }
      try {
        return { kind: "response", status: response.status, body: await readJupiterJson(response) } as const;
      } catch {
        return { kind: signal.aborted ? "timeout" : "malformed-response", status: response.status } as const;
      }
    } catch {
      return { kind: signal.aborted ? "timeout" : "provider-failure" } as const;
    }
  };
}

export function createJupiterQuoteTransport(options?: Parameters<typeof createOrderGet>[0]) {
  const get = createOrderGet(options);
  // Extra caller properties or arguments cannot turn a public quote into an order.
  return (request: JupiterQuoteRequest) => get(request);
}

// Only server-side diagnostic and canary readers supply a taker.
export function createJupiterDiagnosticOrderGet(taker: string, options?: Parameters<typeof createOrderGet>[0]) {
  const wallet = address(taker);
  const get = createOrderGet(options);
  return (request: JupiterQuoteRequest, withTaker: boolean, options?: "metis" | "jupiterz" | OrderOptions) => get(request, withTaker ? wallet : undefined, options);
}
