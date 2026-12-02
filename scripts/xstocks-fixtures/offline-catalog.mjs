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

// Additional verified stock/ETF mints used only by the isolated Home evidence
// server (DEBRO_OFFLINE_PORTFOLIO_MODE). They are absent from the default
// catalog so existing unit/browser contracts are unchanged.
export const portfolioMints = {
  AAPLx: fixtureMint,
  MSFTx: "So11111111111111111111111111111111111111112",
  QQQx: "SysvarRent111111111111111111111111111111111",
  VTIx: "ComputeBudget111111111111111111111111111111",
};
const portfolioFixtures = [
  { symbol: "MSFTx", name: "Microsoft xStock", isin: "US5949181045", underlying: { symbol: "MSFT", isin: "US5949181045", type: "Equity", exchange: { abbreviation: "NASDAQ" } } },
  { symbol: "QQQx", name: "Invesco QQQ xStock", isin: "US46090E1038", underlying: { symbol: "QQQ", isin: "US46090E1038", type: "ETF", exchange: { abbreviation: "NASDAQ" } } },
  { symbol: "VTIx", name: "Vanguard Total Market xStock", isin: "US9229087690", underlying: { symbol: "VTI", isin: "US9229087690", type: "ETF", exchange: { abbreviation: "NYSE ARCA" } } },
].map((asset) => ({ ...asset, id: `fixture-${asset.symbol}`, description: asset.name, logo: null, isTradingHalted: false,
  deployments: [{ network: "Solana", chainId: null, address: portfolioMints[asset.symbol], stablecoins: [{ decimals: 6, solanaTokenProgram: "Token2022Program" }] }],
}));

const wallet = "SysvarC1ock11111111111111111111111111111111";
const clockAddress = wallet;
const tokenProgram2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const portfolioMode = () => process.env.DEBRO_OFFLINE_PORTFOLIO_MODE;
// Positive raw balances keyed by position order. VTIx is intentionally
// unpriced so "partial" demonstrates a withheld complete total.
const holdings = {
  populated: [
    { mint: portfolioMints.AAPLx, raw: "25000000", pubkey: "SysvarRecentB1ockHashes11111111111111111111" },
    { mint: portfolioMints.MSFTx, raw: "150000000", pubkey: "SysvarS1otHashes111111111111111111111111111" },
    { mint: portfolioMints.QQQx, raw: "40000000", pubkey: "SysvarFees111111111111111111111111111111111" },
  ],
  partial: [
    { mint: portfolioMints.AAPLx, raw: "25000000", pubkey: "SysvarRecentB1ockHashes11111111111111111111" },
    { mint: portfolioMints.MSFTx, raw: "150000000", pubkey: "SysvarS1otHashes111111111111111111111111111" },
    { mint: portfolioMints.QQQx, raw: "40000000", pubkey: "SysvarFees111111111111111111111111111111111" },
    { mint: portfolioMints.VTIx, raw: "200000000", pubkey: "SysvarStakeHistory1111111111111111111111111" },
  ],
};
const prices = { AAPLx: 353.085, MSFTx: 428.5, QQQx: 512.3 };

export function catalogResponse(url, options) {
  if (["api.dev.backed.fi", "api.stage.backed.fi"].includes(url.hostname)) {
    if (process.env.DEBRO_OFFLINE_CATALOG_MODE === "error") return new Response("Synthetic upstream failure", { status: 503 });
    // Isolated evidence mode: a successful catalog response with no assets, so
    // an empty catalog can be distinguished from a retrieval failure.
    if (url.pathname === "/api/v2/public/assets" && process.env.DEBRO_OFFLINE_CATALOG_MODE === "empty") {
      return Response.json({ nodes: [], page: { currentPage: 0, hasNextPage: false } });
    }
    if (url.pathname.endsWith("/price-data")) {
      const ticker = decodeURIComponent(url.pathname.split("/").at(-2));
      const quote = Object.hasOwn(prices, ticker) ? prices[ticker] : null;
      return Response.json({ quote });
    }
    if (url.pathname !== "/api/v2/public/assets") throw new Error("Unexpected xStocks request");
    const page = Number(url.searchParams.get("page"));
    const extra = portfolioMode() ? portfolioFixtures : [];
    return Response.json({ nodes: page === 0 ? [...fixtures, fixtures[0], ...extra] : [], page: { currentPage: page, hasNextPage: false } });
  }
  if (url.hostname === "api.devnet.solana.com") {
    const { method, id, params } = JSON.parse(options.body);
    if (method === "getGenesisHash") return Response.json({ jsonrpc: "2.0", id, result: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG" });
    if (method === "getBalance") {
      if (![wallet, ...(portfolioMode() === "multi" ? ["SysvarRent111111111111111111111111111111111"] : [])].includes(params[0]) || (params[1]?.commitment !== undefined && params[1].commitment !== "finalized")) throw new Error("Unexpected balance request");
      if (portfolioMode() === "rpc-error" || portfolioMode() === "balance-error") return Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Synthetic balance failure" } });
      const value = ["populated", "partial", "balance-positive", "multi"].includes(portfolioMode()) ? 1250000000 : 0;
      return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 123 }, value } });
    }
    if (method === "getAccountInfo") {
      if (params[0] !== "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU") throw new Error("Unexpected account");
      return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 123 }, value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", executable: false, data: { program: "spl-token", space: 82, parsed: { type: "mint", info: { decimals: 6, isInitialized: true } } } } } });
    }
    if (method === "getTokenAccountsByOwner") {
      if (portfolioMode() === "rpc-error") return Response.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "Synthetic RPC failure" } }, { status: 500 });
      const program = params[1]?.programId;
      const owner = params[0];
      const accounts = portfolioMode() && program === tokenProgram2022
        ? (Object.hasOwn(holdings, portfolioMode()) ? holdings[portfolioMode()] : []).map((holding) => ({
          pubkey: holding.pubkey,
          account: { owner: tokenProgram2022, executable: false, data: { program: "spl-token-2022", space: 165, parsed: { type: "account", info: {
            owner, mint: holding.mint, state: "initialized", tokenAmount: { amount: holding.raw, decimals: 8 },
          } } } },
        }))
        : [];
      if (["populated", "partial", "multi"].includes(portfolioMode()) && program === "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") accounts.push({
        pubkey: owner === wallet ? "11111111111111111111111111111111" : "So11111111111111111111111111111111111111112",
        account: { owner: program, executable: false, data: { program: "spl-token", space: 165, parsed: { type: "account", info: { owner, mint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", state: "initialized", tokenAmount: { amount: "12345678", decimals: 6 } } } } },
      });
      return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 123 }, value: accounts } });
    }
    if (method !== "getMultipleAccounts") throw new Error("Unexpected RPC request");
    const mints = Object.values(portfolioMints);
    const value = params[0].map((account) => {
      if (portfolioMode() && account === clockAddress) {
        return { owner: "Sysvar1111111111111111111111111111111111111", executable: false, lamports: 1, rentEpoch: 0,
          data: { parsed: { type: "clock", info: { slot: 123, unixTimestamp: Math.floor(Date.now() / 1000) } } } };
      }
      if (account !== fixtureMint && !(portfolioMode() && mints.includes(account))) throw new Error("Unexpected mint account");
      return { owner: tokenProgram2022, executable: false, lamports: 1, rentEpoch: 0,
        data: { program: "spl-token-2022", space: 82, parsed: { type: "mint", info: { decimals: 8, isInitialized: true, supply: "0", mintAuthority: null, freezeAuthority: null } } } };
    });
    return Response.json({ jsonrpc: "2.0", id, result: { context: { slot: 123 }, value } });
  }
  return null;
}
