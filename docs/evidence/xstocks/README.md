# Official xStocks catalog integration

## Source and read-only inspection (2026-11-24)

The repository's local MCP configuration points to `https://docs.xstocks.fi/mcp`.
The session did not expose its tools natively, so inspection used the configured
endpoint through MCP JSON-RPC: initialize, tools/list, describe-tools and execute.
Only tools annotated read-only were called. No feedback, authenticated, trading,
wallet, issuance or redemption operation was called.

The selected specification is **v2.0.0, `apis/@v2/openapi.json`**. Discovery also
returned v1, `openapi_stale.json`, Internal and Providers definitions; these are
not integration contracts. Documentation search can return stale examples (including
one-indexed pagination), so the selected specification and live responses take
precedence.

Official references:
- [Public assets](https://docs.xstocks.fi/apis/openapi/assets/list_public_assets)
- [Asset by symbol](https://docs.xstocks.fi/apis/openapi/assets/get_public_assets_by_symbol)
- [Indicative price](https://docs.xstocks.fi/apis/openapi/assets/get_public_assets_price_data_by_symbol)
- [Developer concepts](https://docs.xstocks.fi/developers)

## Verified contract and limitations

- `GET /public/assets`: network filter, zero-indexed `page`, pageSize 1–100;
  `{nodes, page: {currentPage, hasNextPage}}`. The adapter reads every bounded page.
- `GET /public/assets/{symbol}` provides individual metadata. The full catalog is
  sufficient for this milestone; detail/search share that snapshot.
- Other public GET endpoints cover multiplier/history, price-data, circulating/total
  supply, reserves, oracles, system status/wallets, corporate actions and bridges.
  They are outside this metadata milestone.
- Public endpoints permit anonymous reads. The selected metadata security array
  contains both `{}` and optional API-key auth; it does not require an API key.
  Anonymous development and stage catalog reads returned HTTP 200.
- Production URL is `https://api.xstocks.fi/api/v2`; development and stage URLs are
  `https://api.dev.backed.fi/api/v2` and `https://api.stage.backed.fi/api/v2`.
  The Brain specifies development/stage as Devnet. Stage is NOT DeBro's Mainnet
  staging environment. Solana deployments have `chainId: null`; this alone does not
  identify the Solana cluster. RPC genesis verification is mandatory.
- `underlying` can be null, and `underlying.type` may be null. Do not infer Equity
  or ETF from a name. Deprecated underlyingSymbol/underlyingIsin are not used.
- `isTradingHalted` is distinct from `trading.isTradingHalted` / `openNow`, which
  describe xChange. None proves Jupiter liquidity, regional eligibility or DeBro
  trading availability.
- Solana deployments expose the xStock mint **without xStock decimals or token
  program**. `stablecoins[].decimals` and `solanaTokenProgram` describe settlement
  stablecoins. They must never be copied to the xStock. The adapter checks the exact
  API mint on finalized Devnet RPC, its initialized mint discriminator, owner,
  parsed program and decimals. These values are observed on-chain; no comparison
  with nonexistent issuer fields is claimed. This is display verification only,
  not a Token-2022 extension/transfer safety review.
- Development sample: `WYNNp`, mint `XDmChzKHMWhtW6vSf4NEAFV7wiVptdMJu3BEBQZV5wc`:
  live RPC returned Token-2022, decimals **8**; settlement USDC reports decimals **6**.
- `GET /public/assets/{symbol}/price-data` returns only `{quote: number|null}`;
  the selected specification provides no currency, timestamp, age or per-result
  source. Developer docs describe cached on-chain/Nasdaq/Blue Ocean sources.
  This does not establish a reliable USD token reference price or freshness.
  The Human Owner confirmed that `quote` is denominated in USD for this
  development integration. The optional server-only quote loader now fetches
  **indicative USD** prices for verified Devnet assets (up to eight concurrent
  requests with an eight-second total budget); invalid/null/failed results
  remain unavailable, without failing issuer metadata. The provider does not
  return a quote timestamp: catalog `fetchedAt` is only the local retrieval
  time. No historical changes or executable trading quotes are inferred.
- No numeric public API rate limit or SLA was established. Errors/429 are treated
  as unavailable, with bounded retry suppression and no authenticated fallback.

## Development implementation boundaries

`XSTOCKS_ENVIRONMENT` accepts `stage` (Owner-selected default) or `development`, both verified on
fixed public Devnet RPC. Other values fail closed. Mainnet support/configuration is
intentionally absent until the Owner approves its isolated read environment.
No browser receives RPC configuration or provider credentials.

Development-only display cache: fresh for 60 seconds, stale on refresh failure for
at most five minutes from successful completion, retry suppression 30 seconds.
Cache is process-local and disappears on restart; there is no persistent fallback.
Malformed pages still fail atomically. Identical symbol/deployment repeats across
Stage pages are deduplicated server-side, while conflicting mint/ISIN identities,
reused mints across distinct symbols, malformed pagination and excessive pages
still fail closed. The API request URL is unchanged; no `listingCountry` filter is
added. A missing/invalid individual mint retains issuer metadata with
verification unavailable. RPC/cluster failures fail the whole
refresh. Unknown mint values are never fabricated.

These operational display defaults do not settle production staleness/rate-limit
policy. The Owner still needs to approve production thresholds and an RPC provider,
and obtain a price contract that identifies currency/source timestamp before prices
can be displayed. Real Mainnet liquidity, execution and eligibility remain separate.

## Verification

`tests/xstocks.test.mts` uses offline fixtures to exercise the response boundary,
network gate, pagination, exact mint selection, Token/Token-2022 ownership,
initialization, invalid decimals, ambiguous deployments, failures, deduplication,
stale expiry and bounded pagination. Live reads establish reachability and a sample
mint only; they are not CI dependencies or evidence of trading compatibility.

Local checks: lint, typecheck, 52 unit tests, production build and 54 offline
authentication HTTP checks passed. Development audit passed under the existing
Owner-approved exception (12 high findings, no new dependencies). A complete live
read returned 101 development assets and verified all 101 exact Devnet mints.
Kit represents account space as bigint; the boundary accepts validated bigint
space as well as JSON numeric space.

## UI integration

Discover and global search receive the official server snapshot. When available,
verified Devnet assets include the Owner-confirmed indicative USD quotes from
`/public/assets/{symbol}/price-data`; unknown quotes remain null, all changes
remain unavailable, and the interface identifies the missing source timestamp.
The quotes are informational and never used for holdings or execution. The existing
local filtering, ticker/name/underlying search, category controls, sorting, 25-row
pagination and URL state operate over the full supplied catalog. API-unknown types
remain unknown, so the Stocks/ETFs filters do not invent classifications. Asset
Detail reads official metadata and verified Devnet mint values. Previous fixture
URLs resolve only when their ticker exists in the official catalog; absence is
explicit, never a substitute fixture. Home and Portfolio continue to use their
labeled illustrative holdings and valuations.

Reviewed TradingView references remain informational. An underlying chart requires
matching underlying ISIN, ticker and exchange; a token chart additionally requires
matching xStock ticker and token ISIN. No chart symbols are guessed for new assets.
The widget, navigation and chart switching are unchanged. No reference/execution
prices are inferred from the chart.

Search loads independently behind Suspense, leaving the shell and illustrative
holdings usable. Discover uses its existing table skeleton. Refresh controls request
a new server render through the same authenticated boundary/cache policy. Client
snapshots also age in an open/retained tab: stale at one minute, removed after five
minutes, even without a new server fetch. API failures have explicit unavailable
messages; missing assets, unknown decimals/programs and unverified mints remain
unavailable. Unknown/failed API configuration never selects Mainnet.

The React checklist covered server-only provider access, auth before reads,
serializable snapshot props, effect cleanup, accessible status text/refresh controls,
and preservation of keyboard search/focus and table interactions.

### Additional live limitation: Stage pagination

Live anonymous Stage reads on 2026-11-24 returned overlapping symbols across
`page=0`, `page=1` and `page=2` with `pageSize=100` (for example KEYSx, GWWx and FASTx
recurred). The Owner authorized deduplication of identical identities in the
backend for development; the adapter retains the first consistent record while
rejecting conflicting identities, broken pagination and cross-symbol mint reuse.
This avoids a full-catalog outage solely due to ordinary repeated records, but
**a successful Stage read after this change has not been independently observed**.
No `listingCountry` filter, environment switch or authenticated endpoint is used.
The separately tested Development catalog validated all 101 assets. Stage is the
Owner-selected default; an inconsistent Stage response renders unavailable. There
is no automatic fallback to Development.
Stage must not be claimed fully accepted until a post-change live read succeeds
and confirms expected coverage; deduplication cannot prove upstream completeness. Development contains test symbols such as
WYNNp; familiar production xStock symbols and classifications are not guaranteed.
The Owner explicitly selected Stage-on-Devnet as the default after the environment
question. This selects the data environment; it does not waive pagination validation.

### UI verification

- `npm run lint`, `npm run typecheck`, `npm test` (57 tests), production build,
  and development audit under the existing exception.
- `node scripts/check-auth-http.mjs --skip-build`: 54 checks, now including official
  catalog HTML/RSC, exact API mint and no static Mainnet mint substitution.
- `DEBRO_OFFLINE_CATALOG_MODE=error node scripts/check-auth-http.mjs --skip-build`:
  the same isolated checks exercise explicit API-error states without fixtures
  appearing as a successful catalog.
- `node scripts/check-xstocks-browser.mjs <Orca browserPageId>` against the isolated
  `check-auth-http.mjs --skip-build --serve-browser` test server: filters, pagination,
  search/URL state, search-to-detail navigation, reviewed chart mapping, disabled
  trading, 320px layout, clock-advanced stale/expiry, unverified/missing assets and
  illustrative Home/Portfolio. Screenshot PNGs and `browser-checks.json` accompany
  this evidence. Synthetic fixtures/session only; no real login/wallet balance or
  trading integration is claimed. Clock changes affect only the isolated browser
  tab. Browser assertions select visible trees because Next partial prefetching
  retains inactive pages.

The preloaded API/RPC fixtures live only in test scripts. Application modules have
no fixture switch, authentication bypass, synthetic key override or test RPC URL.
CI exercises success through the existing offline HTTP check; unit tests cover API
failure, pagination, stale policy and invalid mint cases deterministically.
