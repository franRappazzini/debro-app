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
