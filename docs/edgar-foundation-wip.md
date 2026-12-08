# EDGAR foundation — implementation checkpoint

This is incomplete work for #203 and is not connected to an application route. Do not use it for production ingestion or financial display.

The SEC [API documentation](https://www.sec.gov/search-filings/edgar-application-programming-interfaces) specifies ten-digit CIKs and the submissions and company facts endpoints. `SEC_EDGAR_USER_AGENT` must contain the operator's organization and a real monitored email address; there is no fallback. Example syntax (not an actual contact): `Example Organization contact@example.org`. Do not commit a real private configuration.

`node scripts/audit-edgar.mts` reads the checked-in Mainnet mapping snapshot and requests the SEC ticker registry only when configured. It currently does not fetch the xStocks exchange evidence or verify submissions: records without exchange are candidates, never verified. On 2026-12-08, the unconfigured offline run reported 107 snapshot records, one xStocks issuer ID and 107 unavailable SEC mappings. This is not live SEC coverage; issuer ID identifies the token issuer and does not count distinct SEC registrants.

The client serializes and coalesces requests within a single instance with a one-second minimum interval; it is not a cross-process or cross-instance limiter. No distributed or browser-triggered ingestion is authorized. The prototype must not be used concurrently across jobs. SEC connectivity from the protected Vercel Preview remains unverified.

Before completion: obtain authoritative exchange evidence and implement bounded distinct-registrant verification, real taxonomy/filing/sector classification and reference SEC fixtures; harden and test validation, deadline/cooldown behavior and all negative cases; verify the catalog audit, provider evidence and protected Preview smoke test; review the final diff and run exact-head CI. The current code is a partial contract, not acceptance evidence.
