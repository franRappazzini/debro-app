# Discover and Investment Ticket browser evidence

The baseline is `gecko-mainnet` at `02727616ff5366d7a8fc52358c868f80a5700410`. These are WebKit screenshots from local browser fixtures rendering the broker components with synthetic catalog, wallet and order responses. The fixtures use local navigation and wallet stubs and block external traffic.

| Screen | Before | After |
| --- | --- | --- |
| Discover at 1440 px | [Baseline](webkit-before-discover-1440.png) | [Type column](webkit-after-discover-1440.png) |
| Discover at 390 px | [Baseline](webkit-before-discover-390.png) | [Compact list](webkit-after-discover-390.png) |
| Discover at 1280 px with all metrics | | [Scrollable table](webkit-after-metrics-1280.png) |
| Buy ticket at 1440 px | [Baseline](webkit-before-ticket-buy.png) | [Edited ticket](webkit-after-ticket-buy.png) |
| Sell ticket at 390 px | [Baseline](webkit-before-ticket-sell.png) | [Edited ticket](webkit-after-ticket-sell.png), [review](webkit-after-ticket-reviewed.png) |

Chromium and WebKit both rendered the default desktop table at 1440, 1280, 899 and 864 px, and the compact list at 863, 820, 390 and 320 px. The fixture checked aligned Stock, ETF and Unknown labels, a long asset name, missing prices and returns, Type sorting, filter and search reset, URL-backed metrics and pagination, refresh and last-known data. With all metrics selected at desktop widths, scrolling stayed inside the panel and the identity column retained space. The search field and refresh button had 8 px of separation after the fix. The WebKit baseline overlapped by 18 px at the desktop widths in this fixture.

The ticket fixture checked labelled Buy and Sell estimates, no order request during edit, a single explicit Sell review request with price impact and network costs, the high-slippage alert, the reference notice in read-only edit, and accessible price and market-stat source information. No browser fixture signed or submitted a transaction. Owner acceptance in the authenticated gecko-mainnet environment remains open.
