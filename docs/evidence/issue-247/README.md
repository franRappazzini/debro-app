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

The dedicated `gecko-mainnet` CoinGecko credential, an Owner-authorized test wallet and the canary journal/database were not available in this workspace. The local key was not substituted for the canary key. Receipt-by-receipt comparison against finalized DeBro history, live Preview behavior and Owner acceptance therefore remain to be completed in the authenticated Preview.

## Implementation summary

- Server reader (`lib/portfolio/coingecko-pnl.mts`) through the existing `cgGet`: strict wallet/network/mint/decimals identity, signed decimal bounds, duplicate-row rejection, page-total consistency, a 5-page/300-per-page bound, and `retrievedAt` because the provider exposes no observation timestamp.
- Authenticated wallet-scoped route (`/api/portfolio/pnl`) using the verified Privy session, session scope and the current server-verified associated wallet set. It returns only exact verified xStock mints, drops precision mismatches and marks coverage incomplete; provider errors never reach the client.
- One session-owned React Query per wallet (`lib/data/wallet-pnl.mts`), invalidated after settlement or user refresh, never polled per asset.
- Portfolio Holdings adds a Mainnet-only P&L column with unrealized USD and a reconciled average buy price. The Portfolio summary shows realized and unrealized xStock P&L separately with scope, retrieval time and a methodology disclosure.
- Withheld cases: net trade balance differs from the on-chain holding (transfer in/out), zero-cost sell history, missing provider row, scaled display units (`multiplier !== 1`), inconsistent averages/counts/decimals, incomplete coverage, unreadable positions or unavailable provider. The all-history average buy is shown only before any sell, because after a sell it is not the remaining holding's basis. A withheld metric is an em dash, never zero; null optional provider fields are handled as unavailable rather than rejecting the whole wallet.

## Verification

Executed in this worktree:

- `npm run lint` passed.
- `npm run typecheck` passed.
- `npm run build` passed; `/api/portfolio/pnl` is a dynamic route.
- `npm test` passed: 713 tests, 677 passed, 36 skipped, 0 failed. The skips are pre-existing environment-dependent suites.

New regression coverage includes complete, partial, empty, null, negative and zero values; non-xStock exclusion; closed positions; transfer-in/out; missing rows; changed multiplier; pagination and truncation; wallet/network/mint/decimal mismatches; duplicate or partial network aggregates; rate limits; last-good stale presentation; unreadable positions; settlement invalidation; and wallet/session cache partitioning.

## Remaining acceptance

- Independent exact-head review of financial presentation and authentication.
- Owner acceptance against the authenticated Mainnet Preview, including the dedicated credential and a real selected wallet.
- No live trade was initiated by the agent.
