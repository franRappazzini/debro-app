# Web portfolio verification

Browser evidence for [#293](https://github.com/franRappazzini/debro-app/issues/293). The tested application commit is `bd4d5a255586cb25b319ce6d0ce10d1bd4116dad`. The evidence commit adds documentation and images only.

Headless Chrome exercised the real Next.js routes on loopback using an isolated offline Privy session and synthetic API responses. The fixture used Mainnet display mode to exercise the removed UI and used distinct embedded and external wallet responses. The harness intercepted portfolio, history and market requests, prevented external network calls, and left transfer and signing actions unavailable.

| Flow | Observed result |
| --- | --- |
| Home → Discover → Portfolio and manual refresh | Zero requests to `/api/portfolio/pnl` at both 1440px and 390px throughout the complete scenario. Manual refresh issued one balance and holdings request for the selected wallet. |
| Holdings and valuation | Five desktop columns. Narrow holdings show quantity, value, price and market change without horizontal overflow. The populated wallet displayed a $50.00 estimated valuation, 125.5 USDC and 1.5 SOL, and its allocation chart. |
| History and wallet switch | The populated wallet showed a 49.25 USDC trade debit and 0.00001 SOL network cost. Switching to the external wallet showed its 7 USDC balance and empty holdings and history, with no previous-wallet information. |
| Loading, empty and error | The initial held response showed loading, the successful empty response showed the empty state, and an isolated 503 showed Holdings unavailable. |
| Trade and transfer refresh | Targeted automated tests cover scoped settlement, exact atoms, hold and slot handling, embedded and external wallet transfer authorization, and bounded post-transfer refresh. The browser fixture exercised read flows only. |

[Request and viewport results](checks.json) · [Desktop holdings](holdings-1440.png) · [Narrow overview](portfolio-overview-390.png) · [Narrow holding details](holdings-390.png) · [Desktop history](history-1440.png) · [Narrow loading](loading-390.png) · [Narrow external wallet](external-empty-390.png) · [Narrow initial error](error-390.png)
