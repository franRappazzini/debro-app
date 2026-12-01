# Asset Detail redesign evidence

The browser screenshots use the isolated synthetic authenticated server from `node scripts/check-auth-http.mjs --serve-browser`. Catalog and empty holdings are fixtures; `balances-populated-390.png` and `positions-populated-390.png` use a browser-only injected holding with an exact quantity, never a production data path.

## Chart

The Human Owner cancelled the TradingView Web Component migration. The Asset Detail page again uses the Advanced Chart iframe integration from `a06703e9`: the modular adapter, reviewed symbol mappings, xStock/Underlying switcher, 520px desktop / 360px compact chart, attribution, loading state and Retry. The drawing toolbar is hidden below a 600px chart width (compact) and remains available on desktop. The abandoned `chart-host/`, isolated-host scripts, prototype tests and migration-specific screenshots were removed. No environment variable, host, domain or deployment is required.

The provider bootstrap script is loaded in the authenticated document and runs with page privileges. Restoring this integration does not isolate that third-party script; a dedicated security review is deferred and required before live trading. The app neither weakens CSP nor claims that the iframe alone provides isolation. Chart loading confirms the widget embed only, never market-data availability or correctness.

## Sticky side column

At 900px and 768px the whole right column (ticket and Market info) sticks 12px below the shell header with a 12px gap. At 600px the ticket remains pinned while Market info scrolls within the remaining space. At 480px the ticket returns to normal page flow. Mode selection uses measured heights with `ResizeObserver` and window resize only; there is no scroll-event suspension, so the ticket is never unpinned by scroll position. The named Market info region is keyboard focusable and keeps an explicit focus-visible outline.

## Tabs

The selected tab uses the secondary surface and weight 600 without a checkmark, underline, outline or shadow per the Owner's direction. The fill alone measures 1.18:1 against the light primary surface, below the 3:1 non-text criterion; tests preserve the 4.5:1 selected-text checks and document that limitation in both themes. Selection is exposed through `aria-selected`; keyboard focus remains visible. The chart-source switcher alone uses a 32px container, 28px options and 13px labels; the ticket switcher remains 40px.

## Captures

`scripts/check-asset-polish-browser.mjs` runs against the synthetic server and is the source of the `polish-*` captures. `polish-chart-desktop.png` and `polish-legacy-chart-390.png` / `polish-legacy-chart-320.png` show the restored chart on desktop and compact widths; `polish-legacy-chart-error-390.png` and `polish-legacy-chart-retry-390.png` cover forced bootstrap failure and Retry. `polish-open-orders-390.png` replaces the earlier defective Open orders capture. `polish-legacy-desktop-sticky.png` and `polish-ticket-sticky-short.png` show the current sticky modes. The `polish-header-*`, ticket, about, missing-mapping and populated balances/positions captures are reused because those areas are unchanged. Older `chart-*`, `open-orders-390.png`, `sell-units-390.png` and `browser-checks.json` come from the initial redesign and are historical where they differ from the current compact drawing-toolbar or sticky behavior.

## Validation and limits

The 93 HTTP authorization checks, lint, typecheck, tests and production build pass. The targeted lockfile update moves `cross-spawn` from 7.0.6 to 7.1.2; the development audit reports 0 critical and the 12 previously approved highs, with no new exception. Browser checks do not establish live holdings, live financial execution, deployed CSP behavior or visual acceptance; Human Owner visual acceptance remains outstanding.
