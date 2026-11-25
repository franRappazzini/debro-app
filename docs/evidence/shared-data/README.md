# Shared data and navigation

Tracks [Issue #44](https://github.com/franRappazzini/debro-app/issues/44). Two focused PRs target `development`.

## Catalog slice

Exact dependency: `@tanstack/react-query@5.108.4`. Each mounted, server-authorized BrokerSession owns an in-memory QueryClient. Logout, expiry, SDK identity mismatch, failed session verification and unmount cancel and clear it. A new account remounts the provider. No persistence adapter, tokens in keys, browser storage or authorization cache is introduced.

`/api/assets/catalog` verifies Privy on every request before calling the existing server xStocks adapter; bearer precedence and private/no-store headers match the price API. Search, Discover and Asset Detail observe one catalog query (60s stale / 30min GC). Authentication starts a nonblocking prefetch. Page/RSC authorization remains independent. Asset metadata is no longer redundantly fetched for title generation and page render; the client title uses the cached asset name.

Tests cover catalog in-flight deduplication, warm cache reuse, retained content on background failure, cancellation/late response isolation, request options, and session lifecycle. HTTP checks verify invalid/expired/mismatched credentials on HTML/RSC and both APIs, bearer precedence, no-store and exact verified Devnet metadata through the protected API.

## Before baseline

`before.json` and desktop/mobile PNGs were captured on the actual `https://dev.debro.finance` deployment before implementation, using its existing valid Privy session. No credentials were read or recorded. Baseline deployment: `dpl_Bk3FihxRGud6SqKLTC6RxnGeUSfW`, commit `6f90be24f88c77dfe4317bece23215379fb14594`.

The eight-link sequence includes first and repeated Home, Discover, Portfolio and AAPLx visits. Times measure click to a different main containing its heading and no busy descendants; skeleton frames count animation frames containing a skeleton/busy indicator. Resource timings count same-origin API and route requests during each transition. Values are observational, not controlled latency benchmarks. Request arrays are paths only.

Repeated visits measured Discover 550ms/32 skeleton frames, Portfolio 247ms/14, Home 241ms/0 and Asset Detail 658ms/2. The screenshots use 1280×844 and 390×844 browser viewports; mobile emulation is not a physical device test.

## Excluded scope

Portfolio RPC, wallet balances/positions, Jupiter, transaction execution, Mainnet, production/deployment configuration, provider alternatives, persistent private data and redesign.

## Price and navigation slice

Prices use session-owned per-identity queries (id, issuer ID, ticker and exact mint) with 15s staleTime / 5min GC and a 15s refresh interval. Queries started together are batched up to the existing 25-asset API limit. A table observation can serve Asset Detail directly. Cancellation aborts the batch when all consumers cancel; changing one consumer does not cancel another's live request. Existing server identity/Devnet validation and non-executable USD labels remain.

Client observation expiry remains 30s, accounting for server age and conservatively subtracting request duration. Display checks expiry independently of query freshness and refresh success. Cached expired observations render unavailable. No catalog timestamp in price keys causes needless refetches of an unchanged identity.

Removed the four route loading files and per-page authorization Suspense fallbacks. The existing authenticated layout boundary handles initial authorization, and App Router transitions retain the current page while independently authorized destination RSC resolves. Initial uncached catalog loads still use component skeletons. Catalog Refresh now invalidates the shared query in place, preserving dialog/filter/chart state and showing existing content during refresh.

PR 1 [#45](https://github.com/franRappazzini/debro-app/pull/45) passed repository CI and was automatically squash-merged into `development` at `8105b623a7aa03ca0b925966d9ecb55f32e98aa5`. Its feature preview reported Vercel `Resource provisioning failed` before any build logs; this infrastructure failure was not bypassed or repaired through configuration changes. The normal development-branch deployment was then created by the existing Git integration.

Independent review found and corrected two issues before PR 2 completed: per-observer polling tasks now coalesce in a 10ms batch window, and displays schedule their nearest observation expiry rather than relying on a one-second tick. Regression coverage includes separate timer tasks and the real display hook's expiry/focus behavior. An irreversible rejected-session flag also prevents an older successful session check from reviving content after an API authorization rejection; lifecycle tests verify this and account-change cache disposal.

## Automated results and catalog deployment check

After the review fixes: lint, typecheck, all 83 tests and the synthetic production build pass. All 73 built-application offline HTTP checks pass, including malformed/expired/mismatched Privy credentials, protected HTML/RSC, both APIs, bearer precedence, no-store and exact Devnet metadata. The dependency audit passes under the existing exception (12 approved highs, no critical or new findings).

PR 1's actual development deployment `dpl_C6WEL7bTJChp9BUYKRKfcqPXEVsP` reached READY and retained the `dev.debro.finance` alias. Reloading the authenticated real browser on AAPLx rendered the private shell and asset detail with exactly one initial `/api/assets/catalog` resource entry. No session credentials or account identifiers were read or recorded. Final PR 2 evidence uses `check-shared-navigation.mjs` and `check-shared-data-live.mjs` after its development deployment is ready.
