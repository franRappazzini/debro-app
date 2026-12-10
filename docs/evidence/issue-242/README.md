# Issue #242 — catalog logos and 24h market change evidence

- Issue: [#242](https://github.com/franRappazzini/debro-app/issues/242)
- Target: `gecko-mainnet`
- Branch: `franRappazzini/reuse-catalog-logos-and-prices-with-24h-change-i`
- Scope: presentation only. No new endpoint, per-holding request, price source, financial calculation or trading change.

## What this evidence shows

A temporary local fixture route (`/preview-242`, removed after capture) rendered the real
`PositionsPanel` / `AssetRow` and the real `createPortfolioColumns()` price cell with
synthetic holdings. It reuses local demo images in place of CoinGecko image URLs and
synthetic change values, so no credentials, wallet data or live services were involved.

Captured with the Orca browser at three viewports:

| Name | Viewport | Row template | Overflow |
| --- | --- | --- | --- |
| `desktop.png` | 1280×900 | `"identity price value" "identity price quantity"` | none |
| `mobile.png` | 390×844 | `"identity value" "price quantity"` | none |
| `small-mobile.png` | 320×740 | `"identity value" "price quantity"` | none |

`browser-checks.json` records the measured geometry and the rendered states:

- Home: AAPLx `+1.24%` positive, TSLAx `-2.31%` negative, SPYx `0.00%` neutral,
  NVDAx `—` unavailable, KOx missing price `—`; each change sits directly beneath its
  per-share price, with quantity and market value retained.
- Portfolio: the same price/change pairs render under the existing `Price` column and in
  the responsive mobile meta line (`quantity units · $price/unit change`).
- Separate-basis changes carry the accessible/tooltip text `24-hour market change`;
  aggregate data adds `RWA aggregate`; stale data adds `Some market data may be stale.`;
  missing change is `24-hour change unavailable` and a muted em dash.

## Fixture limitation

The headless browser in this environment never resolved `img.decode()`, so the existing
`AssetLogo` `onLoad` gate left already-fetched images hidden. For the screenshots only,
images the browser had actually loaded were made visible through the DOM; no application
markup or state was changed. Real CoinGecko image loading on an authenticated page is
part of the Owner-checkable Preview acceptance below.

## Owner acceptance

The authenticated Mainnet Preview pages (Home, Portfolio desktop/mobile, Asset Detail
Positions) are Owner-checkable on the integrated `gecko-mainnet` deployment. This local
evidence does not claim live Mainnet acceptance.
