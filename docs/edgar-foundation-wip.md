# SEC EDGAR foundation

EDGAR is a read-only corporate-data source; xStocks remains authoritative for the underlying security, and the SEC is not used for prices or trading. There is no browser route, automated refresh, or application startup dependency. See the SEC's [API documentation](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) and [access guidance](https://www.sec.gov/about/webmaster-frequently-asked-questions).

## Configuration and operation

Supply `SEC_EDGAR_USER_AGENT` with the organization's name and a real monitored contact email. Example syntax only: `Example Organization contact@example.org`. Do not commit a real contact or environment file. No API key is needed. Missing or malformed configuration returns `unconfigured`, independently of the rest of the app.

Run one controlled audit at a time, outside web requests:

```sh
node --env-file=.env.local scripts/audit-edgar.mts > /tmp/debro-edgar-coverage.json
```

The command reads the actual Mainnet verified-assets snapshot and enriches it from the xStocks public catalog only when symbol, underlying ISIN and Solana mint match. It then matches SEC registry ticker/exchange and verifies distinct registrants against Submissions. It retrieves Company Facts for five reference CIKs. The script has a local exclusive lock; if interrupted without cleanup, verify no audit is running before removing `${TMPDIR:-/tmp}/debro-edgar-audit.lock`. The SEC client serializes requests, coalesces identical in-flight requests, spaces requests at least one second apart, bounds queue, retries, response sizes and deadlines, respects Retry-After, and shares cooldown within the client. The lock and scheduler are local to one machine/process, not a global distributed limiter. Operators must not run simultaneous jobs on different hosts or initiate SEC fetches from web requests; distributed coordination is deferred to #206. HTTP errors and configuration failures are returned as bounded diagnostics without upstream bodies or credentials.

Ticker case and the `.`/`-` class separators are normalized; the exchange aliases in `lib/edgar/identity.mts` are explicit. No token suffix, fuzzy company name or ISIN-derived CIK is used. Registry matches without verified exchange and Submissions evidence are only candidates. Operating eligibility requires a matching issuer, operating entity, annual US filing, non-financial SIC and US GAAP taxonomy; unknowns remain ineligible. Financial-sector/real-estate and foreign profiles are excluded from standard fundamentals pending review. Funds are never assigned operating-company fundamentals. SEC registry does not supply ISIN; it remains xStocks security evidence.

## Evidence and limitations

The [2026-12-08 audit](evidence/edgar/catalog-2026-12-08.json) reconciled 108 verified assets: five verified US-GAAP operating-company candidates, 57 other verified registrants with taxonomy/profile review pending, six foreign, 21 specialized, 17 funds, one unknown classification and one unmapped security. There were 88 distinct candidate CIKs requested; `VIDAx` did not match its stated ticker/exchange, and `SHEINx` lacked a supported classification. These counts are a dated snapshot, not a hardcoded catalog invariant. An SEC match is not a statement that a specific metric exists or that share classes are comparable.

The compact [reference samples](../tests/fixtures/edgar/reference-2026-12-08.json) were selected from the official registry, Submissions and Company Facts responses on the recorded date. Their endpoint URLs and accession/filing metadata are retained; sampled values are not synthetic and do not represent complete filings. Failure-path test data is synthetic. No raw megabyte SEC response, contact field or user data is checked in.

The protected Vercel server-runtime smoke test remains **outstanding**. On 2026-12-08 an unauthenticated request to the current gecko-mainnet generated deployment returned HTTP 200, and project metadata reported SSO and password protection disabled. The Owner must restore and verify independently enforced protection for the branch alias and generated deployment URLs under the [runbook](security/GECKO_MAINNET_RUNBOOK.md) before a protected diagnostic or integration; do not create a share/bypass link. Then run the registry and AAPL Submissions/Company Facts checks in that authorized Preview runtime and record statuses, CIK, approximate bytes and date without bodies or secrets. A local response is not Vercel evidence.
