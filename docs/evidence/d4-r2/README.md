# D4-R.2 investment completion and data refresh

## Completion

The investment ticket shows editable terms, review, processing and recovery actions. An independently reconciled purchase or sale opens a native modal using the existing broker dialog surface and design tokens. It reads actual quantities and USDC amounts from the verified settlement. The cost conversion is indicative. The expanded detail shows the reconciled SOL amount when available.

The client accepts success only while tracking an active operation or when the recovery endpoint started from a pending journal entry and finalized it in that read. An already-finalized record returned by the recovery lookup does not qualify, even when it has never been acknowledged. Dismissal stores a browser acknowledgement scoped to the authenticated user and operation. Done, close and Escape return focus to the amount field. View portfolio dismisses before routing. No acknowledgement writes to the journal. Polling stops for terminal operations, and unresolved operations can still recover after navigation or reload.

[Purchase on desktop](purchase-modal-desktop.png) · [Sale on mobile](sale-modal-mobile.png)

## Refresh policy

- Portfolio uses one private query per authenticated broker session and environment. The response contains only the server-verified wallet set. Initial load, wallet changes, manual refresh and finalized activity refresh it. Home and Portfolio revalidate a five-minute-old cache on entry and use a five-minute interval while visible. Hidden tabs, focus and Asset Detail do not initiate periodic wallet reads. Concurrent consumers share the in-flight request.
- CoinGecko's oldest Solana observation across wallet pages supplies the neutral Updated timestamp. Fresh Mainnet snapshots have retrieval age below 120 seconds and observation age below 180 seconds. A healthy snapshot that ages past either fresh limit remains cached through the normal five-minute cycle, with its balances, valuation and allocation intact. A missing observation, an observation already 180 seconds old at retrieval, a failed refresh, an unresolved settlement or a reached multiplier boundary still degrades the relevant data. Cached balances remain indicative. Association is verified by a separate authenticated request, with the existing 120-second validity and foreground revalidation.
- After settlement, the wallet snapshot is stale until its index timestamp reaches the verified transaction block time. Older journal records without a block time use the submission timestamp. Catch-up attempts run immediately and then after 4, 12 and 30 seconds, stopping when the index catches up, the session ends, the tab is hidden between attempts, or the provider returns 429. The wallet endpoint does not establish signature inclusion, so its observation time is a catch-up signal.
- Research reads use 60 seconds for indicative prices, 24 hours for static metadata and five minutes for on-chain statistics. Home, Discover, global search and Asset Detail use a shared cache. Asset Detail requests only its asset, using qualified coin IDs and, if necessary, verified RWA IDs and mint statistics. Returned prices also update the catalog view. Both caches prefer the newer provider observation when the verified asset, source and denomination match. A later retrieval of an older observation leaves the selected price, associated change and price retrieval timestamp intact. Repeated retrieval of the same observation can renew the retrieval cache without moving the provider timestamp. Coin and aggregate RWA timestamps are evaluated independently across source switches. Equivalent requests are coalesced and concurrent detail IDs are batched. The existing server cache remains public-data-only and per process. Market fetches do not trigger wallet reads.
- CoinGecko transport honors numeric and HTTP-date Retry-After across requests in the same server process, including Wallet API calls. Transient transport and 5xx errors can retry once. There is no distributed provider cooldown across server instances.
- Mainnet deposit and withdrawal execution are disabled in the existing capability policy. The local Devnet funding preview has no verified settlement event, so exiting it no longer refreshes balances. Independent RPC balances and Jupiter evidence still serve the trade ticket and the server's order authorization. Cached holdings and indicative prices carry no authority to trade.

## CoinGecko price comparison

Coin markets supplies CoinGecko's aggregated USD coin price and its own `last_updated`. The tokenized RWA fallback has a separate observation time and can represent multiple products referencing the same underlying. The Wallet API reports the selected network's indexing time and per-token balance, USD price and USD value. The documented wallet payload does not describe a separate timestamp for each token price, assert the same venue aggregation as Coin Markets, or specify a Token-2022 multiplier basis for xStocks. Retrieval time records when DeBro obtained a response. [Coin Markets](https://docs.coingecko.com/reference/coins-markets) · [Price methodology](https://www.coingecko.com/en/api/price-aggregation-methodology) · [RWA data guide](https://www.coingecko.com/learn/tokenized-rwa-data-api-guide) · [Wallet API guide](https://www.coingecko.com/learn/track-crypto-wallet-transactions-balances-pnl)

The sanitized wallet fixture has 286,420 atoms at 8 decimals. With a synthetic multiplier of 2, the same position has 0.0028642 base units and 0.0057284 displayed units. At a fixture Wallet API value of $0.85926, its price is $300 per base unit and $150 per displayed unit. Applying a $300 market price directly to the displayed units would show $1.71852. The fixture demonstrates how a denomination mismatch can produce a discrepancy. No paired live observations establish the cause or magnitude for the enrolled wallet. [Wallet reader fixture](../../../tests/coingecko-wallet.test.mts) · [Solana Scaled UI Amount guide](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide) · [Prior public-address endpoint check](../jupiter-spot-quotes/D4_R_1_MARKET_VALUATION.md)

Home and Portfolio therefore retain the existing wallet valuation. They verify the wallet amount and price × balance relationship, then normalize the Wallet API value to the RPC-verified displayed quantity. A scheduled multiplier boundary invalidates the displayed valuation until the next eligible refresh. CoinGecko's coin and RWA prices remain indicative research data. Devnet continues to calculate compatible unscaled values from cached holdings and its existing reference prices. Jupiter quotes are used for trading only.

## Provider request comparison

Counts are actual calls to the injected CoinGecko transport in a deterministic replay against the baseline and current adapters. The replay uses one wallet page, a single server instance, 108 verified research assets and a completed trade whose first wallet read is behind. Route, timer, focus and settlement events are driven by the recorded policies. Fresh market backgrounds, wallet association, RPC reads, trading and charts are outside the CoinGecko counts below. The separate browser fixture exercises the normal UI.

| Scenario | Market before | Market after | Wallet before | Wallet after |
| --- | ---: | ---: | ---: | ---: |
| Cold Home | 9 | 9 | 1 | 1 |
| Warm Discover → Portfolio → AAPLx | 0 | 0 | 0 | 0 |
| Two AAPLx revisits after price expiry | 6 | 2 | 2 | 0 |
| Focus after another minute hidden on Asset Detail | 3 | 0 | 1 | 0 |
| Settlement, first wallet observation behind | 0 | 0 | 3 | 2 |
| Total | 18 | 11 | 7 | 3 |

On cold direct Asset Detail, a primary price and mint-statistics response take two provider requests. An asset missing a complete primary price pair may require one targeted RWA request. Pagination or cold server instances can increase totals.

Replay from the repository with dependencies already installed.

```sh
fixture_baseline=$(mktemp -d /tmp/debro-d4r2-base.XXXXXX)
git archive e757560d lib | tar -x -C "$fixture_baseline"
ln -s "$PWD/node_modules" "$fixture_baseline/node_modules"
node scripts/measure-d4-r2-refresh.mjs "$fixture_baseline"
```

For the independent browser check, use the disposable signing fixture server and run `scripts/check-investment-browser.mjs` with the local fixture tab ID and `--canary --signing --lifecycle`. The flow uses a synthetic wallet and intercepted settlement responses. Protected Preview and the enrolled wallet remain outside this verification.

The follow-up regressions exercise both ends of a complete five-minute display cycle, preserve the observed timestamp and allocation on Home and Portfolio, and confirm that provider failure, index lag and scheduled multiplier activation remain visible as stale. Adapter and client-cache tests replay out-of-order full and targeted market responses and a change between price sources.
