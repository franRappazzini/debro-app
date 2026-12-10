# Issue #248 — disabled Futures navigation evidence

- Issue: [#248](https://github.com/franRappazzini/debro-app/issues/248)
- Target: `gecko-mainnet`
- Scope: navigation presentation only. No Futures route, page, link, trading, provider or database change.

## What this evidence shows

The real `ApplicationShell` / `AppSidebar` / `NavigationItem` / `MobileNavigation` components
were rendered through a temporary local fixture route (`/preview-248`, removed after capture).
No credentials, wallet data, live services or Mainnet funds were involved.

Captured with the Orca embedded browser:

| File | Viewport | Rail |
| --- | --- | --- |
| `desktop-expanded.png` | 1280×900 | expanded, Futures tooltip visible |
| `desktop-collapsed.png` | 1280×900 | 64px collapsed rail, Futures tooltip visible |
| `mobile-390.png` | 390×844 | mobile bottom bar, four existing destinations |
| `mobile-320.png` | 320×740 | mobile bottom bar, four existing destinations |

`browser-checks.json` records the measured behaviour:

- Futures sits after Watchlist in the shared sidebar metadata with `href: null` and
  `desktopOnly: true`; `activeNavigation("/futures")` is `null`.
- The unavailable items are non-navigating buttons with `aria-disabled="true"` (not the
  native `disabled` attribute), so they stay hoverable and keyboard focusable. Enter on the
  focused Futures item leaves the URL unchanged.
- Each button is described by a `role="tooltip"` element containing
  `Futures · Coming soon` (Watchlist uses the same copy). The tooltip shows on hover and
  focus, is dismissed with Escape, and is `position: fixed` so the scrollable rail
  (`overflow-y: auto`) cannot clip it. It works with the rail expanded (224px) and
  collapsed (64px, where the label is visually clipped).
- The mobile bottom bar keeps exactly its existing four equal-width slots at 390px and
  320px, with no horizontal overflow; Futures is sidebar-only.

## Accessibility snapshot at 1280px

```text
- navigation "Primary navigation"
  - list
    - listitem
      - link "Home"
    - listitem
      - link "Discover"
    - listitem
      - link "Portfolio"
    - listitem
      - button "Watchlist" [disabled]
      - tooltip "Watchlist · Coming soon"
    - listitem
      - button "Futures" [disabled]
      - tooltip "Futures · Coming soon"
```

`aria-disabled` is reported as disabled by the accessibility tree while the control stays
focusable; there is no destination to activate.

## Owner acceptance

The authenticated Mainnet Preview is Owner-checkable on the integrated `gecko-mainnet`
deployment. This local evidence does not claim live Mainnet acceptance.
