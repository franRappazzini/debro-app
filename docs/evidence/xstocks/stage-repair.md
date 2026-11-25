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

## Optional indicative USD quotes

The price slice is independent from catalog rendering. Discover loads prices for
requested rows; Asset Detail loads its price through the same protected server
endpoint. Global search and the catalog remain usable while prices are pending,
missing or failed. Existing sorting/filtering applies to available values, with
unknown prices last; unloaded/unavailable reference values remain unknown.

`GET /api/assets/prices?asset=aaplx` re-verifies the session and resolves up to 25
requested route IDs against the fresh, deduplicated Stage catalog. It only fetches
prices for verified Devnet assets. Cache identity includes issuer ID, exact ticker
and mint, and clients check those identities before displaying a response. This
prevents quote reuse across changed/ambiguous token identities. Responses are
private/no-store; no provider calls or credentials move into the browser.

The server uses four concurrent lookups, four seconds per request and eight seconds
per batch; finite nonnegative numeric quotes are accepted as USD. Null/malformed
quotes, 429/5xx, timeouts and network errors affect only the price. Valid observations
are cached for 30 seconds; unavailable values have a short retry cache. The UI drops
expired observations and refreshes periodically without overlapping requests. The
cache is bounded to 1,000 identities and contains no sessions or credentials.
`receivedAt` is retrieval time, **not** a fabricated provider/source timestamp.
Client expiry subtracts server cache age using the response check time, so device
clock skew does not extend an old observation.
Prices are explicitly indicative, not executable quotes; changes remain null.

Live checks through the new adapter returned 913 verified Stage assets, AAPLx
`353.435 USD`, NVDAx `152.12 USD`, and an unavailable BRK.Bx quote without losing
BRK.Bx metadata. Values change over time; these are observation evidence only.

Local validation: 66 unit tests, lint, typecheck, production build, and 64 protected
HTML/RSC/API HTTP checks each in success and API-error modes. Price tests cover
batch validation, identity-specific caching, expiry, concurrency and isolated
missing/malformed/rate-limited/network failures. The preloaded fixtures remain
isolated test scripts; there is no application auth bypass or synthetic key option.

PR #38 merged with successful CI. Its actual Vercel development deployment
`dpl_DEbP4Q6XrigYrPGbLfJ1SUKscowf` rendered 913 assets in signed-in Discover at
`https://dev.debro.finance/design-preview/discover`. Final quote/deployed flow
verification is recorded on [Issue #34](https://github.com/franRappazzini/debro-app/issues/34)
after the price PR merges. Close it only when the live acceptance checks pass.

## Remaining warm-JWKS prerender failure

The first live functional pass after #39 succeeded: 913 Stage assets, prices in
Discover and Detail, BRK.Bx detail despite its missing quote, global search to
NVDAx, verified mint/chart mapping, mobile layout and unchanged illustrative
holdings. Runtime log verification caught a remaining error on navigation POSTs.
Do not treat the successful screenshots as sufficient runtime acceptance.

Mapping the exact deployed stack (`_03e424qc5124_._.js`, line 4 columns 150176 and
191799) identified the official Node SDK's JOSE remote-JWKS cache freshness check:
`Number.isFinite(a) && Date.now() < a+b`. This runs before catalog access, explaining
why the catalog's connection boundary and deferred client clock did not fix it.
The narrow fix awaits `connection()` before official SDK verification too. The SDK,
its key cache, session/expiry checks, credentials and authorization rules remain
unchanged; no substitute verifier, cache bypass or extended session is introduced.
The signed-in live acceptance script exercises navigation POSTs and runtime logs
must be clean on the new deployment before closing #34.
