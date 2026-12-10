# Issue #246 — Discover multi-period returns and 7-day sparklines evidence

- Issue: [#246](https://github.com/franRappazzini/debro-app/issues/246)
- Target: `gecko-mainnet`, based on merged #244/#245
- Branch: `issue-246-discover-multi-period-returns`
- Scope: Discover presentation plus the existing CoinGecko market-data contract. No new endpoint, call, polling, dependency, execution, fee, valuation, balance, auth, watchlist or streaming change.

## What this evidence shows

A temporary local fixture route (`/review-246`, removed after capture) rendered the real
`DiscoverPanel` with 108 synthetic `MarketAsset` rows projected through the real
`marketView`, so the desktop table, mobile rows, sort select and metric control were the
production components. The route only supplied fixture data; it did not override Discover
markup or CSS.

Captured with headless Chrome over the DevTools Protocol at exact viewport sizes. The
desktop/mobile switch is a container query on the panel, so these are the measured
results:

| Name | Viewport | Layout | Document overflow | Rows overflowing | Row height | Sparkline |
| --- | --- | --- | --- | --- | --- | --- |
| `small-mobile.png` | 320×1000 | mobile list | none (320/320) | 0 of 25 | 73px | none (desktop column only) |
| `mobile.png` | 390×1000 | mobile list | none (390/390) | 0 of 25 | 73px | none (desktop column only) |
| `desktop.png` | 1440×1000 | desktop table | none (1440/1440) | 0 of 25 | table rows | 104×32 per row |

`browser-checks.json` records the full measurements. The default desktop headers are
`Asset`, `Price` (with 24h change below), `7-day change`, `30-day change` and
`7-day price trend`; the always-available sort selector offers all 22 key/direction
choices and the desktop column control exposes 1-year change, volume, market cap and
liquidity. Mobile keeps the compact identity/price row requested in Owner visual review
(type and market line, price and 24h change) without the sparkline or metric strip.

## Provider evidence (read-only, 2026-12-10)

A bounded read-only sample of the existing batched CoinGecko Pro request
`/coins/markets?...&sparkline=true&price_change_percentage=24h,7d,30d,1y` was taken with
the workspace's secure credentials. No key or response body was printed or stored.

- 130 provider rows for the `xstocks-ecosystem` category; 106 of the 108 verified registry
  assets matched by exact CoinGecko ID (2 have no category row).
- Non-null 7d returns: 105 assets; 30d: 104; 1y: 62 (the provider's 1-year history is
  genuinely partial for recently listed tokens). 7-day sparkline: 101 assets, 0 to 168
  points, no non-finite or non-positive values.
- Request count is unchanged: one batched catalog request plus the existing RWA and
  on-chain statistics batches. Measured payload for the 250-row catalog:
  baseline 113,070 B (22,256 B gzip), multi-period without sparkline 132,112 B (24,642 B
  gzip), with sparkline 428,339 B (164,684 B gzip). Observed response time stayed within
  provider noise (approximately 0.5–0.6 s for each variant), and the targeted per-asset
  refresh used by detail/trading surfaces requests `sparkline=false`.

## Fixture limitation

The screenshots use synthetic prices and returns and local placeholder logos. Live
CoinGecko values on an authenticated page are part of the Owner-checkable Preview
acceptance below.

## Owner acceptance

The authenticated Mainnet Preview `/discover` page at desktop and mobile widths is
Owner-checkable on the integrated `gecko-mainnet` deployment. This local evidence does
not claim live Mainnet acceptance.
