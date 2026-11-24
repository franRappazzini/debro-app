# Phase 2B.3 — Asset Detail and TradingView

Stage 2 passed CI and merged through PR #24 before this slice began. Dedicated asset routes now contain an approximately 65/35 desktop chart/operations layout and mobile identity, chart, Buy/Sell, instrument information and expandable technical details. There are no empty future tabs. Buy/Sell remain disabled and issuer hours are not presented as DeBro/Jupiter execution availability.

## Independent compatibility and identity checks

Before application integration, a standalone local HTML page used TradingView's [official Advanced Chart embed](https://www.tradingview.com/widget-docs/widgets/charts/advanced-chart/). The `KRAKEN:AAPLXUSD` spot pair rendered candlesticks, drawing tools, indicators and provider attribution. The mobile widget was independently checked at 390px: [capture](compatibility-token-mobile.png). An outer fixed-height wrapper is required because the autosized script resets its own container to 100% height.

Each of the 30 issuer product pages was reviewed for token/underlying ISIN and its explicitly Solana-tagged contract address. Mainnet addresses are documentation references, clearly separated from the Devnet demo workspace; this is not on-chain wallet validation or an execution allowlist. No issuer hours were established, so that field remains unavailable.

For chart mappings, official TradingView symbol pages were checked using their canonical `window.initData.symbolInfo` records, rather than assuming a URL implies a valid symbol. Token spot mappings required exact exchange-qualified symbol, base currency and spot type; underlying mappings required the issuer-linked exchange and underlying symbol to resolve exactly with an appropriate instrument type. [Review evidence](symbol-verification.json) records the accepted canonical identifiers without storing live prices. Nine verified token spot charts are preferred. The other 21 instruments use explicitly labeled verified underlying charts; this means no verified token mapping is included in these fixtures, not that no token chart can exist elsewhere.

For instruments with both mappings, the chart can switch explicitly to the underlying and back. If neither mapping exists, the component reports that no verified chart symbol is available. There is no guessed-symbol fallback. Widget settings use the same candlestick, top/drawing toolbar and date-range options at every viewport size; TradingView controls its own responsive overflow behavior.

## Loading, error and data separation

The embed is local to Asset Detail, mounts with the official script, preserves provider attribution and cleans up its iframe on unmount/symbol changes. Loading has a skeleton and bounded timeout; a real script error exposes Retry. An iframe load means the embed loaded, not that price data is available. TradingView owns data-level availability feedback inside its cross-origin frame; an external chart link is always available.

Demo quotes remain separate from TradingView's market data, explicitly labeled as illustrative and not execution prices. No chart price, change or balance is scraped into the application.

## Verification and screenshots

Lint, strict typecheck, 33 unit tests, production build and zero-vulnerability audit pass. Unit tests cover mapping selection/fallback/absence, identifier shapes and full-tool candlestick configuration. Browser check: `node scripts/check-asset-detail-browser.mjs <Orca browserPageId>` against port 3001. [Results](browser-checks.json).

The browser check exercises token/underlying switching, a real script-load failure (one test-only intercepted script URL returning 404), Retry recovery, technical disclosure and issuer mint text, disabled trading, no active primary navigation, correct mobile order/no overflow at 390/320px, underlying-only mapping and direct-entry Back to Home. The failure capture intentionally includes that injected network error; the application has no debug URL or failure switch.

- [Desktop with technical details](detail-desktop.png)
- [390px identity](detail-390.png), [chart](chart-390.png), [operations](operations-390.png)
- [320px identity](detail-320.png), [chart](chart-320.png), [operations](operations-320.png)
- [Explicit underlying fallback](underlying-fallback.png), [script failure](chart-error.png)

Desktop browser mobile emulation is not a physical-device or assistive-technology certification. No expanded-chart mode was added. Widget market availability remains provider-controlled and can change. No auth, wallet queries, xStocks API calls, orders, blockchain transactions, deployments, dependencies or governance changes were introduced.
