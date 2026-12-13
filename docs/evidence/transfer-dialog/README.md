# Transfer funds browser evidence

The before captures use `31e82e18`, the merged #277 baseline. The after captures use the redesigned dialog. Both render the application’s React dialog, design-system controls, CSS and Inter font in Chromium 158.0.8127.109. The localhost fixture supplies 54 eligible synthetic assets, a long Solana-format destination, duplicate symbols with distinct mints, and exact balances. Wallet prompts and API responses are simulated.

| Capture | Panels in order |
| --- | --- |
| [320 × 640](mobile-320.png) | Before, after, searchable asset view |
| [390 × 844](mobile-390.png) | Before, after, searchable asset view |
| [1280 × 900 and 1440 × 900](desktop.png) | 1280 across the top, 1440 across the bottom. Before on the left, after on the right. Each panel crops the original viewport around the dialog. |
| [320 × 290](short-viewport.png) | Asset search and the form scrolled to the CTA after a keyboard-like resize |
| [390 × 540 states](mobile-states.png) | Transfer loading, balance error, pending, success |

The full 54-asset sweep covered 320, 360, 390, 768, 1280 and 1440 CSS px. On the 320 px baseline the dialog had 53 px of horizontal overflow and clipped its heading and form. After the change, all six layouts showed zero horizontal overflow in the page, dialog, form and results. Desktop width stayed at 440 px. At 320 × 290 the header and Close remained visible, the picker scrolled vertically, and the form CTA was reachable by scrolling.

Separate cases covered 0, 1, 2 and 7 assets. Browser interactions exercised symbol and name search, empty results, Tab and Escape, Back, focus return, touch selection, Max, invalid amounts and addresses, and switching the synthetic wallet. Selection preserved the destination and generated zero transfer calls. Embedded and external approval fixtures verified the selected mint, exact atoms, one open modal during the wallet prompt, and pending recovery after reopening. The external cancellation case verified zero submissions.

Mobile runs used touch and viewport emulation. Physical-device keyboards, live wallet approval and Mainnet settlement remain outside this evidence.
