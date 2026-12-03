# Block C1 — Buy/Sell investment experience

The Mainnet research detail page offers indicative market order previews for
verified xStocks. The Devnet wallet and portfolio remain isolated. The ticket
shows balance unavailable and disables percentage shortcuts when there is no
verified Mainnet balance for the selected account. Confirmation stays disabled
throughout the application.

## Visual evidence

The local built application used synthetic authentication and deterministic
quote and market fixtures. The embedded chart is the existing public
TradingView widget. The dark capture applies the existing design-system
tokens locally. Application theme activation is unchanged.

| State | Capture |
| --- | --- |
| Buy ticket, light | [Buy ticket](c1/buy-ticket.png) |
| Buy order review, light | [Buy review](c1/buy-review.png) |
| Sell ticket, light | [Sell ticket](c1/sell-ticket.png) |
| Sell order review, light | [Sell review](c1/sell-review.png) |
| Expired price and manual refresh, light | [Expired price](c1/expired-price.png) |
| Mobile review after a material price change, dark | [Mobile review](c1/mobile-dark.png) |

The browser checks cover keyboard focus on entering review and returning to
edit, invalid input, keyboard direction changes, asset switching, debouncing, balance isolation,
exact-input reviews, expiry, manual refresh, updated terms, disabled
confirmation, and overflow at 320, 390, 768 and 1440 pixels. Use the existing
synthetic server in `scripts/serve-discover-fixture.mjs` with the offline
build from `npm run test:auth:http`. Set its synthetic cookie on a loopback
Orca tab and run `node scripts/check-investment-browser.mjs <orcaPageId>`.
There are no fixture controls or completion flows in the application.

## Live indicative prices

A loopback handler with synthetic authorization used the existing Jupiter
transport and public Mainnet mint and Clock reads. Buy used 25 USDC for
AAPLx. Sell used a typed 0.1 AAPLx quantity and showed the actual scaled
quantity attached to the resulting raw input. Both directions returned HTTP
200 for the initial preview and for a second request preserving the exact
input. All four responses supplied fresh mint evidence and remained
execution-ineligible. The Buy preview and review each estimated
0.07111085 AAPLx and the Sell preview and review each estimated 35.069639 USDC
for 0.09999998 AAPLx. All four reported a 0.1% indicative trading-cost rate.
The separate offline HTTP suite covers authentication
through the built route and rejects unsupported query combinations.

Effective prices use the quoted settlement amount and scaled xStock quantity.
The view shows the documented indicative trading-cost rate when positive,
leaves fee amounts unconfirmed and makes no payer or fee-coverage claim.
Quote totals are used directly. [Jupiter Get Order documentation](https://developers.jup.ag/docs/api-reference/swap/order)

No transaction was signed, executed or broadcast. No wallet balance read,
taker-specific order, or funds reservation was needed for live verification.
