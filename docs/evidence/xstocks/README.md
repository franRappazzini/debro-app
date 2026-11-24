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
  **No price request/display integration is enabled**; prices and changes remain
  unavailable for official catalog screens, never replaced with demo values.
- No numeric public API rate limit or SLA was established. Errors/429 are treated
  as unavailable, with bounded retry suppression and no authenticated fallback.

## Development implementation boundaries

`XSTOCKS_ENVIRONMENT` accepts `development` (default) or `stage`, both verified on
fixed public Devnet RPC. Other values fail closed. Mainnet support/configuration is
intentionally absent until the Owner approves its isolated read environment.
No browser receives RPC configuration or provider credentials.

Development-only display cache: fresh for 60 seconds, stale on refresh failure for
at most five minutes from successful completion, retry suppression 30 seconds.
Cache is process-local and disappears on restart; there is no persistent fallback.
Incomplete/invalid pages fail atomically. A missing/invalid individual mint retains
issuer metadata with verification unavailable. RPC/cluster failures fail the whole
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
