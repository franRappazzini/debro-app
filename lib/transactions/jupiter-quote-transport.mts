import { env } from "node:process";
import { exactInOrderParams, type JupiterQuoteRequest } from "./jupiter-contract.mts";

const orderUrl = "https://api.jup.ag/swap/v2/order";
const maxResponseBytes = 128 * 1024;
const deadlineMs = 5_000;

async function readJson(response: Response): Promise<unknown> {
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

export function createJupiterQuoteTransport({
  fetcher = fetch,
  apiKey = () => env.JUPITER_API_KEY,
}: { fetcher?: typeof fetch; apiKey?: () => string | undefined } = {}) {
  if (typeof window !== "undefined") throw new Error("jupiter-server-only");
  return async (request: JupiterQuoteRequest) => {
    const key = apiKey()?.trim();
    if (!key) return { kind: "missing-credentials" } as const;

    const url = new URL(orderUrl);
    url.search = exactInOrderParams(request).toString();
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
        return { kind: "response", status: response.status, body: await readJson(response) } as const;
      } catch {
        return { kind: signal.aborted ? "timeout" : "malformed-response", status: response.status } as const;
      }
    } catch {
      return { kind: signal.aborted ? "timeout" : "provider-failure" } as const;
    }
  };
}
