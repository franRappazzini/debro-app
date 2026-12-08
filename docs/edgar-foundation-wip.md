# SEC EDGAR foundation

EDGAR is a read-only corporate-data source; xStocks remains authoritative for the underlying security, and the SEC is not used for prices or trading. There is no browser route, automated refresh, or application startup dependency. See the SEC's [API documentation](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) and [access guidance](https://www.sec.gov/about/webmaster-frequently-asked-questions).

## Configuration and operation

Supply `SEC_EDGAR_USER_AGENT` with the organization's name and a real monitored contact email. Example syntax only: `Example Organization contact@example.org`. Do not commit a real contact or environment file. No API key is needed. Missing or malformed configuration returns `unconfigured`, independently of the rest of the app.

Run one controlled audit at a time, outside web requests. The audit uses the approved gecko-mainnet coordinator database, so it also requires `DEBRO_ENVIRONMENT=gecko-mainnet`, `DEBRO_CANARY_NETWORK=mainnet` and `DEBRO_CANARY_DATABASE_URL`, with migration `0009` applied:

```sh
node --env-file=.env.local scripts/audit-edgar.mts > /tmp/debro-edgar-coverage.json
```

The command reads the actual Mainnet verified-assets snapshot and enriches it from the xStocks public catalog only when symbol, underlying ISIN and Solana mint match. It then matches SEC registry ticker/exchange and verifies distinct registrants against Submissions. It retrieves Company Facts for five reference CIKs. It runs under the shared database advisory lock and persisted cooldown, so it cannot overlap an ingestion job or another audit. The SEC client serializes requests, coalesces identical in-flight requests, spaces requests at least one second apart, bounds queue, retries, response sizes and deadlines, and respects Retry-After. Operators must not run simultaneous jobs on different hosts or initiate SEC fetches from web requests. See [EDGAR snapshots and fundamentals API](edgar-snapshots.md) for durable snapshots and the ingestion runbook. HTTP errors and configuration failures are returned as bounded diagnostics without upstream bodies or credentials.

Ticker case and the `.`/`-` class separators are normalized; the exchange aliases in `lib/edgar/identity.mts` are explicit. No token suffix, fuzzy company name or ISIN-derived CIK is used. Registry matches without verified exchange and Submissions evidence are only candidates. Operating eligibility requires a matching issuer, operating entity, annual US filing, non-financial SIC and US GAAP taxonomy; unknowns remain ineligible. Financial-sector/real-estate and foreign profiles are excluded from standard fundamentals pending review. Funds are never assigned operating-company fundamentals. SEC registry does not supply ISIN; it remains xStocks security evidence.

## Evidence and limitations

The [2026-12-08 audit](evidence/edgar/catalog-2026-12-08.json) reconciled 108 verified assets: five verified US-GAAP operating-company candidates, 57 other verified registrants with taxonomy/profile review pending, six foreign, 21 specialized, 17 funds, one unknown classification and one unmapped security. There were 88 distinct candidate CIKs requested; `VIDAx` did not match its stated ticker/exchange, and `SHEINx` lacked a supported classification. These counts are a dated snapshot, not a hardcoded catalog invariant. An SEC match is not a statement that a specific metric exists or that share classes are comparable.

The compact [reference samples](../tests/fixtures/edgar/reference-2026-12-08.json) were selected from the official registry, Submissions and Company Facts responses on the recorded date. Their endpoint URLs and accession/filing metadata are retained; sampled values are not synthetic and do not represent complete filings. Failure-path test data is synthetic. No raw megabyte SEC response, contact field or user data is checked in.

## Preview connectivity

The Owner's 2026-12-08 clarification on #203 and #210 authorizes the controlled read-only diagnostic without Vercel login; it does not change trading or grant permission for financial actions. At 2026-12-08T19:41:25Z, an operator-controlled, fixed-endpoint diagnostic in Vercel Preview (`dpl_E4LfjVFZFqCd7jiACEA4G3VRu9ye`, no alias) returned HTTP 200 for the SEC registry (518,861 bytes), AAPL Submissions (163,708 bytes) and AAPL Company Facts (3,859,564 bytes). Both company responses matched CIK `0000320193`. Requests were sequential, paced and bounded; no raw response or contact was logged. The short-lived diagnostic accepted only an operator-held token and fixed targets; it was not added to the application.

The existing Vercel variable is scoped to the `gecko-mainnet` Git branch and was absent from this unbranched diagnostic deployment. The diagnostic used the same locally configured `SEC_EDGAR_USER_AGENT` supplied transiently by the operator over HTTPS. Therefore this establishes Vercel outbound connectivity with the configured identifiable contact; it does not establish that the branch-scoped variable was injected into this temporary deployment. The first unbranched Preview reported `unconfigured`; no SEC call was made by that attempt.
