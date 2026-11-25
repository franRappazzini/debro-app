// Synthetic contract fixture loaded ONLY into isolated test processes, never the app.
// Same shapes as the official v2 metadata and jsonParsed Devnet RPC responses.
export const fixtureMint = "XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc";
export const fixtures = [
  { symbol: "AAPLx", name: "Apple xStock", isin: "CH1436219187", underlying: { symbol: "AAPL", isin: "US0378331005", type: "Equity", exchange: { abbreviation: "NASDAQ" } } },
  { symbol: "SPYx", name: "S&P 500 xStock", isin: "CH1436219729", underlying: { symbol: "SPY", isin: "US78462F1030", type: "ETF", exchange: { abbreviation: "NYSE ARCA" } } },
  ...Array.from({ length: 28 }, (_, index) => ({ symbol: `TEST${String(index).padStart(2, "0")}p`, name: `Test asset ${index}`, isin: "", underlying: { symbol: `TEST${index}`, isin: null, type: null, exchange: null } })),
].map((asset, index) => ({ ...asset, id: `fixture-${asset.symbol}`, description: asset.name, logo: null, isTradingHalted: index === 1,
  deployments: index === 0 ? [{ network: "Solana", chainId: null, address: fixtureMint, stablecoins: [{ decimals: 6, solanaTokenProgram: "Token2022Program" }] }] : [],
}));
export function catalogResponse(url, options) {
  if (["api.dev.backed.fi", "api.stage.backed.fi"].includes(url.hostname)) {
    if (process.env.DEBRO_OFFLINE_CATALOG_MODE === "error") return new Response("Synthetic upstream failure", { status: 503 });
    if (url.pathname === "/api/v2/public/assets/AAPLx/price-data") return Response.json({ quote: 353.085 });
    if (url.pathname.endsWith("/price-data")) return Response.json({ quote: null });
    if (url.pathname !== "/api/v2/public/assets") throw new Error("Unexpected xStocks request");
    const page = Number(url.searchParams.get("page"));
    return Response.json({ nodes: page === 0 ? [...fixtures, fixtures[0]] : [], page: { currentPage: page, hasNextPage: false } });
  }
  if (url.hostname === "api.devnet.solana.com") {
    const { method, id, params } = JSON.parse(options.body);
    if (method === "getGenesisHash") return Response.json({ jsonrpc: "2.0", id, result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" });
    if (method === "getTokenAccountsByOwner") return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 123 }, value: [] } });
    if (method !== "getMultipleAccounts" || params[0].some(mint => mint !== fixtureMint)) throw new Error("Unexpected RPC request");
    return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 123 }, value: params[0].map(() => ({
      owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", executable: false, lamports: 1, rentEpoch: 0,
      data: { program: "spl-token-2022", space: 686, parsed: { type: "mint", info: { decimals: 8, isInitialized: true, supply: "0", mintAuthority: null, freezeAuthority: null } } },
    })) } });
  }
  return null;
}
