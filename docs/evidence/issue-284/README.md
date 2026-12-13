# Broker footer browser evidence

Chromium and WebKit exercised Home, Discover, Portfolio and Asset Detail in a local Next.js production fixture. The browser used synthetic session, market and ticket data. External provider traffic was blocked and no live wallet actions were used.

| Capture | What it shows |
| --- | --- |
| [Home at 1440 × 900](home-1440.png) | One footer row at the shell gutter with the expanded desktop rail. |
| [Discover at 390 × 844](discover-390.png) | The end of the scrolling market list above the mobile navigation. |
| [Portfolio at 320 × 844](portfolio-320.png) | The footer at the bottom of a short, wallet-free Portfolio. |
| [Asset Detail at 390 × 520](asset-390.png) | The footer above the floating Buy/Sell shortcut and mobile navigation with a simulated 34px bottom inset. |

The viewport matrix covered both rail states at 1440 and 1280px and the mobile layout at 390 and 320px on all four routes. Portfolio also covered the 900/901px and 1279/1280px transitions. Checks included footer count, alignment with the content gutter, normal document flow, absence of horizontal page overflow, active navigation, disabled Futures, keyboard order and focus styles, and link hit targets. Asset Detail exercised the sticky desktop ticket, the mobile shortcut's scroll and focus behavior, and both sides of the Buy/Sell selector. A nonzero bottom safe area was simulated by substituting 34px for the bottom inset in the CSS while keeping the existing layout formulas.

The institutional site serves the [Website](https://debro.finance/) and [Learn](https://debro.finance/learn) pages and links to [DeBro on X](https://x.com/debrofinance). GitHub reported the broker repository as private, and neither the institutional site nor the repository configuration identified an official public project destination. The institutional privacy page covers the waitlist, and the broker has no verified approved Privacy or Terms destination.
