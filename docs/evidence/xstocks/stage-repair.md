# Stage catalog repair — Issue #34

## Scope and live findings (2026-11-25)

The Owner requires the exact Stage Solana endpoint with zero-indexed pagination,
no listingCountry filter and no environment switch. The Owner also confirms that
`price-data.quote` is USD. This supersedes the initial price-currency uncertainty
and duplicate rejection policy recorded in the earlier evidence.

Live reads completed pages 0–10: 1,053 rows, 913 unique stable issuer IDs, no
conflicting identities in that snapshot. The response contains valid dotted and
underscored symbols (`BRK.Bx`, `SPLIT_TEST`, `Test_NEW_MINT`) rejected by the initial
validator. AAPLx's price endpoint returned HTTP 200 with `{quote:353.085}`.

Vercel development runtime logs independently confirmed errors on Discover, Home
and Portfolio: `Next.js encountered the unstable value Date.now() while
prerendering`. These were runtime/prefetch failures despite the earlier green build.

## Catalog and runtime fix

Group all fetched records by official `id` before mint verification. Keep a complete
first record for consistent duplicates; do not merge token fields. Conflicting
mint, symbol, token ISIN or underlying identity quarantines that issuer ID only.
Malformed duplicate identities are quarantined too. Distinct issuer IDs sharing a
route symbol or mint are also omitted as ambiguous. Halt status is conservative:
any duplicate reporting a halt prevents the retained record reporting not halted.

Keep route slugs compatible while allowing official dots/underscores. URL recovery
still rejects traversal, slashes, query propagation and encoded-path injection.
Server cache-clock checks now follow `await connection()`. Client freshness state
starts deterministically from the snapshot; `Date.now()` runs only in its effect.
No auth/session, wallet, chart or trading flow changes are made.

A complete live adapter run returned **fresh, 913 assets, all 913 Devnet mints
verified**, in 7.736 seconds. The fixed verifier uses the same public Devnet RPC,
genesis hash, initialized mint checks, program ownership and decimals checks.

## Acceptance status

Issue #34 remains open pending deployed Discover/search/detail and indicative USD
price verification. The next focused change loads quotes independently, so quote
failure cannot block catalog rendering. No fabricated price changes or execution
quote claims are permitted.
