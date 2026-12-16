# Verified asset catalog preparation

[#298](https://github.com/franRappazzini/debro-app/issues/298) · Reviewed 2026-12-16 · Offline catalog

The inactive catalog projects the existing verified Solana Mainnet registry, including all 108 exact mints, asset IDs, tickers, issuer IDs, token and underlying ISINs, token programs and decimals. The registry was verified with the [xStocks issuer catalog and Solana mint accounts](../coingecko-catalog/discovery.md). Catalog generation uses the frozen identity snapshot and checked-in classification evidence. Only those previously verified mints are admitted to the candidate. No runtime consumer imports the candidate.

## Issuer evidence and parity

The [Backed product catalog](https://assets.backed.fi/products) and linked issuer product pages document each token and its underlying. The per-product pages were reviewed separately from the xStocks Public Assets API, which returned HTTP 403 during the earlier audit. The [classification snapshot](../../../lib/market-data/issuer-classification.snapshot.json) records the published token ISIN, underlying ISIN, described instrument class, and source URL for every mint. The existing issuer snapshot relates the token ISIN to the exact Solana mint. The offline join requires the same network, mint, token ISIN and underlying ISIN. URL slugs and ticker text can locate references. They carry no weight in matching or determining class.

The existing Discover grouping puts exchange-traded funds and commodity trusts in the ETF category. The underlying instrument description governs the projection when issuer copy uses "stock price" generically next to the name of an ETF or trust. SLVx preserves the existing Discover category based on the underlying exchange-traded silver trust. VCXx continues to describe listed closed-end fund shares under the stock category. These are Discover categories for the exposure of tracker certificates. [iShares Silver Trust](https://www.ishares.com/us/products/239855/ishares-silver-trust-fund), [Fundrise Innovation Fund shares](https://fundrise.com/help/articles/43628441340941).

| View | All | Stocks | ETFs | Unknown |
| --- | ---: | ---: | ---: | ---: |
| Active before and after #298 | 108 | 90 | 17 | 1 |
| Inactive issuer candidate | 108 | 89 | 17 | 2 |

The active registry has 107 CoinGecko classification matches. Dropping them without a replacement would lose 101 classifications. The inactive candidate independently verifies 106 classes. [#292 audit](../../jupiter-market-data-migration.md).

- OPENx stays unresolved in the candidate. The verified registry records `US6837121036`. The Backed page publishes `US68371M1077` for the same token ISIN. [Issuer page](https://assets.backed.fi/products/open-xstock).
- TONXx stays unresolved in the candidate. The verified registry records `US92337U3023`. The Backed page publishes `US92337U2033` for the same token ISIN. [Issuer page](https://assets.backed.fi/products/ton-xstock).
- SHEINx has independently matched stock evidence. It stays unknown in active Discover and contributes only to the All filter. [Issuer page](https://assets.backed.fi/products/shein-xstock).

The [per-mint report](parity.tsv) includes each current classification and issuer candidate decision. Reconcile the two ISIN discrepancies and review category differences before proposing a runtime cutover. The active CoinGecko fallback, admission and trade eligibility continue under the existing registry and canary configuration.

## Reproduction

```sh
node scripts/report-verified-catalog.mts
node --test tests/verified-catalog.test.mts tests/market-registry-review.test.mts tests/rwa-review.test.mts tests/coingecko-market-data.test.mts
```

The fixture compares every page of the All, Stocks and ETFs filters with the existing selector. It exercises duplicate registry entries, ticker collisions, cross-network and wrong-mint evidence, omitted and conflicting metadata, deterministic generation and exact-mint identity parity. Report generation and fixtures make zero upstream requests. Reverting the isolated change removes the offline catalog, report and fixtures.
