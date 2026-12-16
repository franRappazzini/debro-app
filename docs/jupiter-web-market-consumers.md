# Jupiter web market consumers in offline builds

[#309](https://github.com/franRappazzini/debro-app/issues/309) uses the same authenticated QueryClient for Home, Discover, global search and research detail. Browser reads use the authenticated `GET /api/assets/market-data` route with the web consumer header and current-only mode. The deployed web binding and unmarked shared requests both read CoinGecko. Shared callers retain history, target IDs and the existing response shape for CoinGecko. The fixture replaces only the web provider binding inside a temporary build. Application inputs and environment variables cannot enable Jupiter.

The adapter uses verified identity and exact mint for every row. Price V3 supplies USD and a nullable 24-hour change. The block reference and retrieval time describe distinct evidence. Tokens V2 supplies independently aged token market cap, liquidity and FDV where available. The existing verified identity remains the label and icon fallback. External icon loading, volume, provider-normalized supply, historical returns, series and incompatible valuation stay unavailable. Candidate prices do not supply the order ticket's amount hint. TradingView charts and EDGAR research retain the existing paths.

## Offline verification

Run `node scripts/check-jupiter-market-browser.mjs <absolute-playwright-module-path> [chrome-executable]` with installed repository dependencies and Playwright outside the project. The script creates an isolated production build, uses synthetic authentication and blocks external browser and server traffic. It prints only sanitized request counts. The ordinary rendering and adapter tests cover unavailable/stale UI, sorting, stock/ETF filters, exact mint, quota, omission, partial fields and provider-error policy.

| Production-mode browser fixture | Browser market requests for cold Home → Discover → detail → back | Provider fixture requests |
| --- | ---: | --- |
| 1440 px, cold server | 1 | 3 Price V3 batches (50, 50, 10), 2 Tokens V2 batches (100, 8) |
| 390 px, warm server and new browser session | 1 | 0 |
| 320 px, warm server and new browser session | 1 | 0 |

The browser checks search, filtering, navigation and document width. All warm route transitions within each session add zero market requests. The 110 Price mints include SOL and USDC. The 108 enrichment mints cover the admitted catalog. The HTTP fixture exercises an omitted row, a valid zero change, bounded stale fallback, a shared cooldown yielding one 429 dispatch and zero immediate repeats, and an expired price after a failed recovery probe. An unmarked legacy request produces the expected CoinGecko response with 7-day change and two mocked CoinGecko calls. Counts describe fixtures and a single cache instance.

Cutover requires independent confirmation of rights, quota, coverage, observed price recency/basis, environment isolation and Owner approval. Keep the current CoinGecko server binding available for rollback and invalidate differently sourced browser observations. [Provider validation](jupiter-market-data-provider-validation.md)
