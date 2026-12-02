# CoinGecko catalog discovery — 2026-12-01

Preliminary discovery only; this is not a reviewed registry or a trading allowlist.
The existing six-asset registry and UI have not been changed.

- CoinGecko xStocks category page 1: 132 entries; 108 have a Solana platform address in the CoinGecko coin list.
- The xStocks production public assets endpoint returned 1,520 records over 16 pages. Each of the 108 addresses above matched exactly one issuer Solana deployment in this retrieval. This count is preliminary: uniqueness, identity, instrument classification and all exclusion criteria still require a full review.
- Two authenticated discovery requests and two authenticated batch smoke requests were made. Both the mint-specific price endpoint and token statistics endpoint returned 20 records for a 20-address request. This is a compatibility check, not a validation of financial units or all assets.
- The public issuer deployment records inspected did not supply token decimals. Do not infer decimals from the existing six assets or enable valuation or execution.

No provider responses or credentials are included here. The registry snapshot, identity review, batching implementation, UI integration and requested end-to-end validation remain outstanding.

## Follow-up observations

Six further authenticated CoinGecko requests retrieved token metadata in five batches of 20 and one batch of 8. All 108 responses reported eight decimals, but this is a provider observation rather than independent mint-account verification. No expanded registry has been admitted. Total authenticated requests consumed for this task: 10.
