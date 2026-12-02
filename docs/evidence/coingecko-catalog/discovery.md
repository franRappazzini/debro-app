# CoinGecko catalog discovery — 2026-12-01

The first stage was preliminary discovery. The resulting snapshot is a research catalog, not a trading allowlist.

- CoinGecko xStocks category page 1: 132 entries; 108 have a Solana platform address in the CoinGecko coin list.
- The xStocks production public assets endpoint returned 1,520 records over 16 pages. Each of the 108 addresses above matched exactly one issuer Solana deployment in this retrieval. At that stage uniqueness, identity, instrument classification and exclusion checks remained to be completed.
- Two authenticated discovery requests and two authenticated batch smoke requests were made. Both the mint-specific price endpoint and token statistics endpoint returned 20 records for a 20-address request. This is a compatibility check, not a validation of financial units or all assets.
- The public issuer deployment records inspected did not supply token decimals. Do not infer decimals from the existing six assets or enable valuation or execution.

No raw provider responses or credentials are included here.

## Follow-up observations

Six further authenticated CoinGecko requests retrieved token metadata in five batches of 20 and one batch of 8. All 108 responses reported eight decimals, but this is a provider observation rather than independent mint-account verification. At that stage no expanded registry had been admitted. Authenticated requests consumed at that point: 10.

## Mainnet mint verification and integration

On 2026-12-01 the public Solana Mainnet RPC returned genesis hash `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`. Read-only `getMultipleAccounts` requests with `jsonParsed` encoding returned 108 mint accounts in batches of 100 and 8. The static snapshot records observed token program and decimals. The automated join retained 108 assets; 24 category entries lacked a Solana deployment. No raw responses are committed. Three retained assets have verified stock classifications, three ETF classifications, and 102 have unknown classifications.

A subsequent bounded adapter smoke test made 13 authenticated CoinGecko requests (maximum concurrency three): 108 assets returned statistics and 77 returned a mint-specific price. Total authenticated requests for this milestone: 23. Price-unit compatibility remains unverified.

The six screenshots and `visual-checks.json` record 1440px desktop and 390px mobile checks of Home, Discover and research Asset Detail using synthetic session and market fixtures. The test checked layout overflow, the network notice and disabled trading. Global Search was checked with mixed-case input, a Mainnet research destination and Escape focus restoration. TradingView remains the existing third-party chart; the screenshots are not price validation.
