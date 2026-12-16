# Verified asset catalog preparation

[#298](https://github.com/franRappazzini/debro-app/issues/298) and [#308](https://github.com/franRappazzini/debro-app/issues/308) · Reviewed 2026-12-16 · Offline catalog

The inactive catalog projects the existing verified Solana Mainnet registry, including all 108 exact mints, asset IDs, tickers, issuer IDs, token and underlying ISINs, token programs and decimals. The registry was verified with the [xStocks issuer catalog and Solana mint accounts](../coingecko-catalog/discovery.md). Catalog generation uses the frozen identity snapshot and checked-in classification evidence. Only those previously verified mints are admitted to the candidate. No runtime consumer imports the candidate.

## Issuer evidence and parity

The [Backed product catalog](https://assets.backed.fi/products), linked issuer product pages and Final Terms document each token and its underlying. The xStocks Public Assets API returned HTTP 403 during the earlier audit. #308 reviewed the official product disclosures and did not retry the API. The [classification snapshot](../../../lib/market-data/issuer-classification.snapshot.json) records the published token ISIN, underlying ISIN, described instrument class, and source URL for every mint. The existing issuer snapshot relates the token ISIN to the exact Solana mint. The offline join requires the same network, mint, token ISIN and underlying ISIN. URL slugs and ticker text can locate references. They carry no weight in matching or determining class.

The existing Discover grouping puts exchange-traded funds and commodity trusts in the ETF category. The underlying instrument description governs the projection when issuer copy uses "stock price" generically next to the name of an ETF or trust. SLVx preserves the existing Discover category based on the underlying exchange-traded silver trust. VCXx continues to describe listed closed-end fund shares under the stock category. These are Discover categories for the exposure of tracker certificates. [iShares Silver Trust](https://www.ishares.com/us/products/239855/ishares-silver-trust-fund), [Fundrise Innovation Fund shares](https://fundrise.com/help/articles/43628441340941).

| View | All | Stocks | ETFs | Unknown |
| --- | ---: | ---: | ---: | ---: |
| Active before and after #298 and #308 | 108 | 90 | 17 | 1 |
| Inactive issuer candidate from #298 | 108 | 89 | 17 | 2 |
| Inactive issuer candidate after #308 | 108 | 91 | 17 | 0 |

The active registry has 107 CoinGecko classification matches. Dropping them without a replacement would lose 101 classifications. The inactive candidate now verifies 108 classes. [#292 audit](../../jupiter-market-data-migration.md).

The issuer's Final Terms dated May 8, 2026 bind the token ISIN to the exact Solana ledger address in §1.1 and give the underlying ISIN and instrument type in §1.2. Both contracts describe common stock and agree with the verified registry. The descriptive product pages and factsheets still publish different ISINs. The classification snapshot uses the contractual source for these two mints and retains the discrepancies here.

| Token | Issuer asset ID in verified registry | Solana Mainnet mint | Token ISIN | Underlying ISIN in registry and Final Terms | Descriptive ISIN |
| --- | --- | --- | --- | --- | --- |
| OPENx | `6c041cdb-afa7-499b-aa9e-f1e5396fed03` | `XsGtpmjhmC8kyjVSWL4VicGu36ceq9u55PTgF8bhGv6` | `CH1473120991` | `US6837121036` | `US68371M1077` |
| TONXx | `5af6f4fd-9b22-4ea8-8db8-9fe461390eed` | `XscE4GUcsYhcyZu5ATiGUMmhxYa1D5fwbpJw4K6K4dp` | `CH1173294211` | `US92337U3023` | `US92337U2033` |

- OPENx Product No. 79. An SEC Schedule 13G for Opendoor independently identifies the same common stock by CUSIP `683712103`. [Final Terms](https://sppdownloaddocumentservice.l-p-a.com/api/DownloadDocument/UPI/CH1473120991/BF%20Final%20Terms%20AND%20Summary%20%28PDF%29), [SEC filing](https://www.sec.gov/Archives/edgar/data/1801169/000201238326002919/xslSCHEDULE_13G_X02/primary_doc.xml), [product page](https://assets.backed.fi/products/open-xstock), [factsheet](https://documents.backed.fi/backed-assets-factsheet-OPENx.pdf).
- TONXx Product No. 81. Nasdaq identified updated common-stock CUSIP `92337U302` following the October 2024 reverse split of Verb Technology. An SEC Schedule 13G for TON Strategy Co also identifies the common stock using `92337U302`. [Final Terms](https://sppdownloaddocumentservice.l-p-a.com/api/DownloadDocument/UPI/CH1173294211/BF%20Final%20Terms%20AND%20Summary%20%28PDF%29), [Nasdaq corporate action](https://www.nasdaqtrader.com/TraderNews.aspx?id=ECA2024-485), [SEC filing](https://www.sec.gov/Archives/edgar/data/1080171/000131586326000263/xslSCHEDULE_13G_X02/primary_doc.xml), [product page](https://assets.backed.fi/products/ton-xstock), [factsheet](https://documents.backed.fi/backed-assets-factsheet-TONXx.pdf).
- SHEINx has independently matched stock evidence. It stays unknown in active Discover and contributes only to the All filter. [Issuer page](https://assets.backed.fi/products/shein-xstock).

The [per-mint report](parity.tsv) includes each current classification and issuer candidate decision. The active CoinGecko fallback, admission and trade eligibility continue under the existing registry and canary configuration. The classification evidence does not establish live API access or price basis.

## Reproduction

```sh
node scripts/report-verified-catalog.mts
node --test tests/verified-catalog.test.mts tests/market-registry-review.test.mts tests/rwa-review.test.mts tests/coingecko-market-data.test.mts
```

The fixture compares every page of the All, Stocks and ETFs filters with the existing selector. It exercises duplicate registry entries, ticker collisions, cross-network and wrong-mint evidence, omitted and conflicting metadata, deterministic generation and exact-mint identity parity. Report generation and fixtures make zero upstream requests. Reverting the isolated change removes the offline catalog, report and fixtures.
