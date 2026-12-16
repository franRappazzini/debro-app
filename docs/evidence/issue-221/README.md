# Issue #221 — native charts on Recharts

Evidence for standardizing the existing native portfolio/performance charts on the
already pinned `recharts@3.11.3`. No dependency was added or upgraded.

## Chart inventory and decisions

| Surface | Source | Classification | Decision |
| --- | --- | --- | --- |
| Portfolio allocation pie | `app/broker/portfolio/allocation-pie.tsx` | Genuine data chart (hand-built SVG arcs) | Migrated to Recharts `PieChart`/`Pie`/`Cell`/`Tooltip` |
| Asset financial trend (line/bar) | `app/broker/financial-chart.tsx` | Genuine data chart | Already Recharts; unchanged behavior |
| Home allocation bar | `app/broker/home/allocation-bar.tsx` | Simple UI indicator (8px segmented meter) | Retained natively; it is an indicator, not a data visualization |
| TradingView market chart | `app/broker/tradingview-chart.tsx`, `app/broker/chart-panel.tsx` | Provider market embed | Not replaced |

No other bespoke data visualization exists in `app/`, `components/` or `lib/`
(the only other inline SVG is the search icon in `app/broker/asset-explorer.tsx`).
There is no portfolio performance-history chart backed by real data, so none was
invented: the issue explicitly forbids adding artificial data/history.

## Implementation

- `app/broker/portfolio/allocation-view.mts` keeps the pure normalization:
  shares are normalized to the sum of positive segments; non-finite,
  zero and negative segments are dropped; a single segment becomes share 1.
- `app/broker/portfolio/allocation-chart.tsx` is the only new Recharts consumer:
  categorical tokens for `Cell` fills, `accessibilityLayer` for keyboard use,
  a tooltip that repeats the exact normalized percentage, no animation, and a
  surface-colored separator stroke only when there is more than one segment.
- `app/broker/portfolio/allocation-pie.tsx` keeps the textual legend and the
  summary label, and loads the chart with `next/dynamic` + `ssr: false`, so
  Recharts is fetched only when an allocation actually exists (empty,
  unvalued, wallet-less and stale portfolios never load it).
- The Home bar and Financials chart were not redesigned. No shared chart helper
  was introduced: a polar pie and cartesian line/bar share no logic beyond the
  library and design tokens.

## Automated tests

`node --test tests/portfolio-allocation-pie.test.mjs` (10 passing) covers:

- two-class shares (75/25), single class (100%), normalization (30/60 → 33.3/66.7),
- empty, zero, negative, NaN and Infinity inputs render no chart,
- stale, unavailable, no-wallet and partial portfolio states expose no allocation,
- legend text and summary label equivalents,
- categorical-token CSS with responsive wrapping and no hard-coded colors,
- exact Recharts pin plus a guard that every Recharts consumer is behind `import()`.

Full suite: `npm test` → 571 passing, 17 skipped, 0 failing.
`npm run lint` and `npm run typecheck` pass.

## Bundle evidence

Production build (Next 16.4.6, Turbopack) of the branch:

- Recharts code is isolated in one async chunk: `static/chunks/3l-dbd_7fq86m.js`,
  385,749 bytes raw / 110,830 bytes gzip.
- The same chunk is referenced by the React-loadable manifests of both lazy
  consumers: the Portfolio allocation chart and the Asset Detail financials chart.
- None of the prerendered routes (`/`, `/discover`, `/portfolio`, `/assets/[id]`,
  `/design-system`, `/login`) includes that chunk in its initial HTML; it is
  fetched only when a chart mounts. The siblings listed for Portfolio are the
  loader runtime (1.8 KB) and the allocation-chart module itself (22.5 KB,
  which imports the library chunk), not the library.

## Screenshots

- `portfolio-allocation-390.png` (390×1500) and `portfolio-allocation-1280.png`
  (1280×1100) are headless-Chrome captures of the production build.
- Because the real Portfolio page requires an authenticated wallet-backed
  session, the captures use a temporary fixture route (not committed) that
  renders the real `AllocationPanel` with 75/25, single 100%, 30/60 (normalized
  to 33/67) and 0% inputs. The authenticated Preview acceptance remains the
  Owner's step.
- Verified from the captured DOM/pixels: three Recharts pies render with
  `#64739A` (stock) and `#B8C5D6` (ETF) categorical tokens, the 0% panel renders
  only its heading, and the legend shows 75%, 25%, 100%, 33%, 67%.
- Tooltip hover/keyboard interaction was not screenshot-verified in headless
  Chrome; its exact text is covered by the unit test (`75%`, `25%`, `33.3%`,
  `66.7%`).
