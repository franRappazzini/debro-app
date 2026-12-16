# Dormant Jupiter market-data adapters

[#301](https://github.com/franRappazzini/debro-app/issues/301) implements offline-verifiable Price V3 and Tokens V2 integration. The existing web and shared APIs still use CoinGecko. The new server-only factory accepts an injected credential and the existing organization-bucket coordinator. It has no route, consumer, environment variable lookup, deployment configuration, or database schema.

## Mapping and availability

| Source | Adapter behavior |
| --- | --- |
| Price V3 | GET `/price/v3` with up to 50 deduplicated exact mints. Keys and decimals must match the verified identity. A provider program, if present, must also match. Positive finite USD prices retain their original JSON decimal, with nullable 24-hour percentage-point changes. USD liquidity keeps its Jupiter all-pools provenance. |
| Tokens V2 | GET `/tokens/v2/search` with up to 100 deduplicated exact mints. Match ID, program, and integer decimals against the verified registry. Optional metadata is display-only. Token market cap, FDV and liquidity retain their provider USD labels. Buy, sell and trader counts are separate 24-hour aggregates. Provider supply and USD volume stay unavailable because their units or methodology are unverified. Neither market cap nor FDV denotes the underlying security's valuation. |
| Timestamps | Receipt time, Price block reference, mint creation time and Tokens record-update time are separate. Block ID orders comparable Price responses. It provides no verified RPC slot or wall-clock trade age. A Tokens record-update timestamp orders record updates and does not establish the age of any individual statistic. Results labelled fresh by the cache meet a retrieval TTL. Valuation separately requires verified observation recency. |
| Invalid or missing fields | Missing mints in otherwise valid, exact-query responses are confirmed omissions. Invalid envelopes, duplicates, mint identity mismatches, and malformed rows remain unavailable without a negative cache. Valid rows survive other rows' failures. If unexpected rows leave the envelope ambiguous, otherwise absent mints remain retryable. Optional fields with invalid or unknown values stay unavailable. |
| Token quantity and indicative value | Price V3 has no verified Token-2022 raw/scaled denominator. An exact valuation requires independently verified basis and recency for the exact network, mint, program, decimals and price block. Raw basis uses unscaled decimal atoms. Scaled basis uses the repository's exact current multiplier ratio and requires the multiplier recorded in the proof to match. Mint evidence expires at a known scheduled boundary. The adapter produces no compatible-basis proof. |

Source contracts and unresolved terms are recorded in the [provider validation](jupiter-market-data-provider-validation.md). Exact identities come from the inactive verified catalog plus the existing wrapped-SOL and native USDC reference mints. Name, symbol and provider verification supply no admission or fallback lookup.

## Fixture budget and failure behavior

The 110-mint offline test uses 3 Price requests (50, 50, 10) and 2 Tokens requests (100, 10), with concurrent metadata and statistics sharing the Tokens batches. Warm detail reads add zero requests. The Price, statistics and metadata retrieval ceilings are 60 seconds, 5 minutes and 24 hours. Confirmed omissions expire 60 seconds after the original shared receipt. Local per-mint caches and in-flight reads share work within an instance. Independent cold instances can duplicate requests and rely on the existing shared admission coordinator.

The offline suite checks duplicate and wrong-identity rows, partial success, original decimal precision, nullable fields, omissions, out-of-order responses, expiry, 429 cooldown without retry, one 5xx retry, bounded timeouts and caller cancellation. The non-unit and scheduled-multiplier fixture validates compatible quantities without authorizing any live valuation. Provider response bodies and credentials are never logged.

## Activation and rollback

Keep the factory unreferenced from application routes and components. Before any future Owner-approved activation, establish:

- Credential permissions, organization and environment quota scope, provider coverage and latency.
- Applicable provider display, combination, cache, retention and attribution terms.
- The meaning and comparable ordering of Price block references, independently verified price observation recency and applicable raw/scaled units.
- Appropriate environment isolation and measured cold, warm and cross-instance request budgets.

Reverting the isolated files removes this implementation. There are no live observations, stored records, or configuration migrations to revert.
