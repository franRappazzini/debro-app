// Loaded ONLY by check-auth-http.mjs's isolated test server via --import.
// Application code never imports this file and has no test bypass or key override.
import { catalogResponse } from "../xstocks-fixtures/offline-catalog.mjs";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "api.privy.io" && url.pathname === "/v1/apps/coffline00000000000000000/jwks.json") {
    return Response.json({ keys: [JSON.parse(process.env.DEBRO_OFFLINE_PUBLIC_JWK)] });
  }
  const catalog = catalogResponse(url, options);
  if (catalog) return catalog;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("External network disabled in offline authentication fixture");
  }
  return originalFetch(input, options);
};
