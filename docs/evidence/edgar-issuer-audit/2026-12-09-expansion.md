# EDGAR expansion evidence — issue 226

The [#220 inventory](2026-12-09.md) recorded 108 assets, 55 last-good eligible assets and 21 excluded specialized assets before this change. These are stored baseline classifications, not verified counts of current available metrics. The 2026-12-09 source-derived fixtures in `tests/fixtures/edgar/normalization/` contain the supported US GAAP tags and annual/quarterly submissions through that date, trimmed to 2021 onward. They are read-only SEC data, not simulated issuer values. The table counts distinct metric IDs with at least one reported or derived point in any annual, quarterly or TTM series, not complete histories or a live database result. Each listed issuer was previously excluded. MSTRx and STRCx have distinct verified ticker identities but share issuer statements; common-share figures are explicitly labelled as issuer common-share data, not preferred-share values.

| Asset | Baseline | Fixture metric IDs | Source observation checked |
| --- | ---: | ---: | --- |
| COINx | excluded | 23 | FY2025 revenue $7,181.325m ([10-K](https://www.sec.gov/Archives/edgar/data/1679788/000167978826000015/coin-20251231.htm)) |
| CLSKx | excluded | 25 | FY2026 assets $5,249.898m ([10-K](https://www.sec.gov/Archives/edgar/data/827876/000119312526476040/clsk-20260930.htm)) |
| OPENx | excluded | 26 | FY2025 revenue $4,371m and gross profit $350m ([10-K](https://www.sec.gov/Archives/edgar/data/1801169/000180116926000010/open-20251231.htm)); gross margin uses those operands |
| JPMx | excluded | 10 | FY2025 revenue $182,447m ([10-K](https://www.sec.gov/Archives/edgar/data/19617/000162828026008131/jpm-20251231.htm)) |
| UNHx | excluded | 22 | FY2025 revenue $447,567m ([10-K](https://www.sec.gov/Archives/edgar/data/731766/000073176626000062/unh-20251231.htm)) |
| MSTRx / STRCx | excluded | 26 each, issuer-level | FY2025 revenue $477.233m ([10-K](https://www.sec.gov/Archives/edgar/data/1050446/000105044626000020/mstr-20251231.htm)) |
| AMBRx | excluded | 25 | FY2024 revenue $32.806m ([20-F](https://www.sec.gov/Archives/edgar/data/1697818/000141057825000996/ambr-20241231x20f.htm)); later annual evidence is incomplete |

Revenue source values above were checked against undimensioned inline-XBRL contexts in the linked filings; CLSK's assets were checked against its Company Facts. A lone generic `Revenues` zero in CLSK's FY2026 facts corresponds to a separate disclosure, while its filing reports $576.534m mining revenue using an issuer-specific tag. The generic zero is not accepted as a verified total. The engine does not equate that custom tag with total revenue. The examples and compact ratio operands are exercised in `tests/edgar/expanded-coverage.test.mts`.

This is a **sample delta**, not a catalog-wide after count. A full per-asset delta and acceptance require the Owner's controlled live backfill and comparison against the baseline; no live ingestion or migration was run here. IFRS-only or non-USD facts, unverified total-revenue definitions, unsupported filing forms and unresolved periods remain gaps. ETF accounting is not treated as company statements. XOMx remains quarantined and VIDAx remains unmapped. Financials and filings remain independent.
