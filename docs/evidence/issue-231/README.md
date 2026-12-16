# Issue 231 — Keep the Asset Detail Buy/Sell ticket persistently accessible

## Delivered

- Extracted the Asset Detail side layout into one shared `DetailSide` used by both
  detail paths: the Mainnet/Research detail with the real Buy/Sell ticket and the
  Devnet catalog detail.
- Replaced the old three-way decision that dropped stickiness when the ticket was
  taller than the viewport. The side column now stays pinned and the ticket gets
  bounded internal scrolling, with the primary Review/Confirm action kept sticky at
  the bottom of that scroll region. Controls are scrollable, never clipped.
- Kept Market info in the pinned column when it fits (`column`) or when it has a
  usable independently scrolling region (`ticket`). When it would displace
  Buy/Sell, it moves below the page content instead (`pinned`) and stays in the
  document.
- Added a compact stacked-layout action above the mobile navigation. It only
  scrolls to and focuses the existing ticket (amount input, review heading or
  status action); it owns no trading state and never executes. Its label follows
  the current ticket state (`Buy/Sell`, `View order review`, `View order status`),
  and it hides while the ticket or its controls are in view/focused so it cannot
  cover the form or compete with the mobile keyboard.

## Root cause

`research-detail.tsx` rendered a plain `detail-side-column` with no sticky
behavior at all, so the real Buy/Sell ticket scrolled away with the page. The
Devnet `DetailSide` had the sticky logic, but it chose `none` whenever the
ticket's own height exceeded the available viewport, and only Market info had an
internal scroll region. Dynamic quote, expanded settings and review states could
therefore grow the ticket past the column and leave its CTA unreachable.

## Responsive interpretation (proposed for Owner approval)

Desktop/tablet keeps the ticket pinned beside research and activity. Narrow
single-column layouts keep the normal research flow and ticket, plus the compact
action described above rather than a fixed full form. The action is one control,
not a second Buy/Sell form.

## Verification (final head)

| Check | Result |
| --- | --- |
| `npm test` | 618 tests: 601 passed, 17 skipped, 0 failed |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed |
| `node --test tests/detail-side-layout.test.mts` | 6 passed |
| Browser layout check (below) | Passed |

The browser check ran against the offline fixture app built from this head with
a synthetic Privy session and the documented investment fixture, using Orca's
embedded browser:

```text
node scripts/serve-discover-fixture.mjs --signing
node scripts/check-investment-browser.mjs <page> --layout --canary --signing --origin=http://127.0.0.1:3199
```

It covers 1440x900, 1280x720, short desktop 1440x600, 1024x768, 768x900,
landscape 844x390 and mobile 390x844 / 320x844; full-page scrolling to the end of
asset activity; long Research; expanded order settings; a quote error; a review
with all disclosures expanded; and the stacked quick action on a review. It
asserts the pinned top stays below the header, no ticket action is clipped or
outside the viewport, Market info remains available when moved below, the quick
action stays above navigation and inside the viewport, and using it adds no
quote request while focusing the same ticket.

Recorded modes at this head: 1440x900 `ticket` (Market info scrolls beside the
pinned ticket), 1280x720 and 1440x600 `pinned` (ticket scrolls internally, Market
info moves below), and all single-column widths `none` with the compact action.

## Evidence

- `browser-layout-checks.json` — viewport, stacked layout and pinned mode.
- `layout-1440x900.png`, `layout-1280x720.png`, `layout-1440x600.png`,
  `layout-1024x768.png`, `layout-768x900.png`, `layout-844x390.png`,
  `layout-390x844.png`, `layout-320x844.png` — desktop, tablet, landscape and
  mobile layouts.
- `layout-1440x600-settings.png`, `layout-1440x600-error.png`,
  `layout-1440x600-review.png`, `layout-1440x900-review-tall.png`,
  `layout-1440x900-research.png`, `layout-390x844-review.png` — dynamic ticket
  and Research states.

## Limitations

- This is deterministic fixture evidence with a synthetic session, not Owner
  live acceptance in the protected Mainnet Preview. The Mainnet signing UI is
  exercised through the offline Privy fixture; no real wallet or funds were used.
- No trade was signed, submitted or executed, and no trading backend, provider,
  eligibility, auth or financial control changed.
- The mobile compact-action interpretation is proposed for Owner approval as the
  issue requests.
