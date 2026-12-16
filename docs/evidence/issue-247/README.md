# Issue #247 — CoinGecko Solana wallet P&L for verified xStock positions

- Issue: [#247](https://github.com/franRappazzini/debro-app/issues/247)
- Target: `gecko-mainnet`
- Branch: `issue-247-wallet-pnl`
- Scope: read-only personal P&L presentation in Portfolio. No trading, ledger, cost-record, schema or credential change.

## Provider validation (read-only)

On 2026-12-10 the documented endpoint `GET /onchain/wallets/{address}/pnl?networks=solana` was probed with the already configured local development CoinGecko Pro key. No secret, wallet address or raw provider response is reproduced here.

| Observation | Result |
| --- | --- |
| Endpoint access with the local key | HTTP 200 for Solana |
| Response identity | `data.id`, `data.type = wallet_pnl` and `attributes.wallet_address` identify the queried wallet |
| Token rows | `token_stats[]` with network, mint address, decimals, realized/unrealized USD, average buy/sell USD, buy/sell counts and token/USD totals |
| Wallet totals | `total_realized_pnl_usd`, `total_unrealized_pnl_usd`, `total_tokens` and per-network totals aggregate **all** Solana tokens, including USDC and unrelated crypto |
| `unrealized_pnl_usd` | String or `null`; `null` is not zero |
| Zero values | Observed as both decimal strings and, for an empty wallet, JSON number `0` |
| Pagination | `per_page` is bounded to 1–300; `total_tokens` is the complete population and repeats on each page; a page past the end returns zero rows |
| Network aggregate | `networks[].tokens` is the full Solana token population on every page (checked with one-row pages), not the page row count |
| Network mixing | EVM and Solana networks in one request return HTTP 400; DeBro always requests Solana only |
| Methodology article | The support article cited by the issue returned HTTP 403 to an unauthenticated fetch. Its documented limitations were not bypassed; the issue summary and provider reference are the basis for the gas/transfer caveats. |

A public Solana wallet with xStock activity (address omitted) returned four Solana token rows: three verified xStock mints and USDC. The provider's net trade quantity (buy amount minus sell amount) equalled the on-chain base-token balance within floating-point noise for two of the three xStocks. The third xStock and USDC differed, consistent with transfers that the P&L endpoint does not attribute. This is the concrete reason DeBro withholds a metric when net traded quantity does not match the exact RPC holding, and why wallet-wide totals are never used as xStock totals.

## Token-2022 Scaled UI Amount

DeBro's verified mint evidence supplies the effective multiplier, decimals, exact base amount and scaled UI amount from the same finalized bank read. The provider's token amounts are base units: for the probed wallet, buy minus sell matched the on-chain base holding for the matched xStocks, while the scaled UI quantity differs by the multiplier. The implementation therefore:

- compares quantities in base units (`position.baseAmount`), never against the scaled display quantity;
- checks that the provider average buy price equals total buy USD / total buy token amount, then converts it to DeBro's displayed unit by dividing by the verified effective multiplier (a unit conversion, not a cost-basis calculation; `average_base * baseAmount = average_ui * uiAmount`);
- never rescales USD P&L, because the multiplier changes display units, not the dollar amount;
- withholds the converted average if the multiplier is not finite and positive, or if the position's mint evidence has expired (`quantityValidUntil`) or a scheduled multiplier change is due (`multiplierChangeAt`), matching Portfolio's existing Scaled UI Amount guards; provider USD P&L remains independently valid.

No custom basis or average-cost engine is introduced.

## Finalized DeBro history

The repository's public finalized Mainnet fixture records a completed DeBro AAPLx buy by the same public wallet probed above: 286,420 AAPLx atoms (0.0028642 base units) for 1 USDC. The provider aggregate for that wallet reports 3 AAPLx buys totalling 0.011429 base units and $4.003, so the known receipt is contained in the aggregate and no contradiction was observed. Aggregated provider token stats do not expose individual trades, so containment does not prove the receipt was indexed; net-quantity agreement likewise proves the current quantity, not complete trade coverage. Exact receipt matching requires the private canary journal, which was unavailable.

The dedicated `gecko-mainnet` CoinGecko credential, an Owner-authorized test wallet and the canary journal/database were not available in this workspace. The local key was not substituted for the canary key. Exact receipt matching beyond the containment check above, live Preview behavior and Owner acceptance therefore remain to be completed in the authenticated Preview.

## Implementation summary

- Server reader (`lib/portfolio/coingecko-pnl.mts`) through the existing `cgGet`: strict wallet/network/mint/decimals identity, signed decimal bounds, duplicate-row rejection, page-total consistency, a 5-page/300-per-page bound, and `retrievedAt` because the provider exposes no observation timestamp.
- Authenticated wallet-scoped route (`/api/portfolio/pnl`) using the verified Privy session, session scope and the current server-verified associated wallet set. It returns only exact verified xStock mints, drops precision mismatches and marks coverage incomplete; provider errors never reach the client.
- One session-owned React Query per wallet (`lib/data/wallet-pnl.mts`), invalidated after settlement or user refresh, never polled per asset. Freshness is age-based: data older than the five-minute refresh window is marked last known even when no request failed, and a failed refetch is also marked stale. The provider publishes no observation time, so no provider-freshness claim is made.
- Portfolio Holdings adds a Mainnet-only P&L column with unrealized USD and a reconciled average buy price. The Portfolio summary shows realized and unrealized xStock P&L separately with scope, retrieval time and a methodology disclosure.
- Withheld cases: net trade balance differs from the on-chain holding (transfer in/out), zero-cost sell history, missing provider row, inconsistent averages/counts/decimals, incomplete coverage, unreadable positions or unavailable provider. The all-history average buy is shown only before any sell, because after a sell it is not the remaining holding's basis. A withheld metric is an em dash, never zero; null optional provider fields are handled as unavailable rather than rejecting the whole wallet. Scaled-token averages are unit-normalized as described above, and USD P&L is not rescaled.

## Verification

Executed in this worktree:

- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run build` passed; `/api/portfolio/pnl` is a dynamic route.
- `npm test` passed: 717 tests, 681 passed, 36 skipped, 0 failed. The skips are pre-existing environment-dependent suites.

New regression coverage includes complete, partial, empty, null, negative and zero values; non-xStock exclusion; closed positions; transfer-in/out; missing rows; Scaled UI Amount normalization and multiplier-expiry guards; pagination and truncation; wallet/network/mint/decimal mismatches; duplicate or partial network aggregates; rate limits; last-good and age-based stale presentation; unreadable positions; settlement invalidation; and wallet/session cache partitioning.

## Remaining acceptance

- Independent exact-head review of financial presentation and authentication.
- Owner acceptance against the authenticated Mainnet Preview, including the dedicated credential and a real selected wallet.
- No live trade was initiated by the agent.

## Owner acceptance follow-up (2026-12-10)

The Owner accepted the merged baseline but asked for coverage and presentation fixes before the issue closes. This follow-up starts from the latest `gecko-mainnet` (including #250's transfer flow) in a new focused branch and PR; it does not change trading, transfers, authentication, valuation, schema or credentials.

### Live Owner evidence

The authenticated Owner Preview session, its selected wallet and the dedicated canary CoinGecko credential were not accessible in this workspace, and no browser tab carried an Owner session. No wallet address, credential or raw provider response was read or recorded. The exact cause of the unavailable TSLAx/KOx rows or the hidden AAPLx average is therefore **not inferred** from the screenshot.

The per-row reason text added here is the minimal read-only diagnostic: after the Preview deploys, expanding **Why?** on a holding reports the sanitized reason category (missing row, quantity mismatch, unit mismatch, inconsistent provider figures, stale multiplier, average hidden after a sell, or unknown holdings) without addresses, tokens or raw responses.

### Corrections and presentation

- A missing or rounded `average_sell_price_usd` no longer hides the independently valid buy-side average, unrealized USD P&L or realized USD P&L. It was never displayed and does not validate a displayed metric.
- Reasons are now tracked per metric instead of one blanket row rejection. The row hint surfaces `Avg buy` and `Unrealized`; realized coverage is reported with the summary. A quantity mismatch is labelled as such, not as proof of a transfer; a mismatch equal to the scaled display amount is reported as an unresolved provider unit rather than silently accepted. When holdings are unknown, a non-zero trade balance withholds realized P&L instead of treating the row as closed.
- Summary realized and unrealized values are separate partial sums with known counts. Unrealized uses the demonstrable denominator of current verified open xStock holdings; realized history has no enumerable denominator and is always labelled coverage-unknown rather than claiming full history from returned rows.
- A known value of zero stays distinct from an unavailable value. No known value renders an em dash, never zero.
- Unknown holdings are no longer treated as closed positions, and stale holdings retain values but never claim complete coverage.
- The Invested assets card now shows two labelled metrics with adjacent coverage, a short CoinGecko attribution and a last-known note. Retrieval UTC time, scope, gas/transfer/indexing caveats and methodology moved into the existing Data status disclosure. Per-row missing values expose a keyboard/touch-accessible reason.

### Verification

- `node --test` focused suites for performance, P&L API, cache, summary rendering and Portfolio UI pass.
- `npm run lint`, `npm run typecheck` and `npm run build` pass in this worktree.
- Full `npm test` is run before delivery; results and the exact final head are recorded on the PR.

Owner acceptance on the authenticated Mainnet Preview remains required; the issue stays open until that acceptance.
