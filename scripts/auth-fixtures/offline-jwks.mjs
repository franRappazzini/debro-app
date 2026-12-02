// Loaded ONLY by check-auth-http.mjs's isolated test server via --import.
// Application code never imports this file and has no test bypass or key override.
import { catalogResponse } from "../xstocks-fixtures/offline-catalog.mjs";
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "api.privy.io" && url.pathname === "/v1/apps/coffline00000000000000000/jwks.json") {
    return Response.json({ keys: [JSON.parse(process.env.DEBRO_OFFLINE_PUBLIC_JWK)] });
  }
  if (url.hostname === "api.privy.io" && url.pathname.startsWith("/v1/users/")) {
    const id = decodeURIComponent(url.pathname.slice("/v1/users/".length));
    if (!["did:privy:offline-a", "did:privy:offline-b"].includes(id)) throw new Error("Unexpected synthetic user");
    return Response.json({ id, linked_accounts: [{ type: "wallet", chain_type: "solana", address: "SysvarC1ock11111111111111111111111111111111", wallet_client: "unknown" }, ...(process.env.DEBRO_OFFLINE_PORTFOLIO_MODE === "multi" ? [{ type: "wallet", chain_type: "solana", address: "SysvarRent111111111111111111111111111111111", wallet_client: "unknown" }] : [])] });
  }
  const catalog = catalogResponse(url, options);
  if (catalog) return catalog;
  if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    throw new Error("External network disabled in offline authentication fixture");
  }
  return originalFetch(input, options);
};
