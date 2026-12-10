# DeBro Design System

Foundation for the approved DeBro visual direction. Components are presentational, token-driven, strongly typed and independent of application pages, authentication, wallets and financial logic.

## Where things live

| Path | Purpose |
| --- | --- |
| `app/globals.css` | Semantic `--ds-*` tokens (light defaults, specimen-scoped dark foundation), spacing, radius and typography. |
| `components/ui/ui.css` | Shared component styles; consumes only semantic tokens and contains no raw colors. |
| `components/ui/` | Typed React components and pure logic helpers. |
| `components/ui/index.ts` | Public barrel for the shared UI API. |
| `components/shell/` | Application Shell components and the single typed navigation config. |
| `components/shell/shell.css` | Header, sidebar, mobile navigation and content gutters; consumes only semantic tokens. |
| `app/design-system/` | Development-only interactive specimen (`/design-system`). |
| `app/broker/home/` + `app/broker/home.css` | Home overview composition built from the tokens and shared components. |
| `docs/evidence/design-system-foundation/` | Browser screenshots, contrast results and validation evidence. |
| `docs/evidence/application-shell-redesign/` | Shell screenshots and responsive/accessibility checks. |
| `docs/evidence/home-redesign/` | Home screenshots per data state plus machine-readable checks. |
| `docs/evidence/redesign-final-polish/` | Final public-route browser measurements and verification matrix. |

## Application Shell

The shell is the shared structure every broker page renders inside. It depends on the tokens and shared components below and owns no data, authentication or financial logic.

| Component | Key props | Notes |
| --- | --- | --- |
| `ApplicationShell` | `search`, `account`, `notice?`, `children` | Composes header, sidebar, main content and mobile navigation. Responsive defaults are CSS-owned; the manual toggle is kept for the session and the last desktop choice is restored from browser-local storage after a reload. |
| `AppHeader` | `search`, `account` | 56px header. Brand switches from the horizontal wordmark to the compact icon when the rail collapses. |
| `AppSidebar` | `navigation`, `active`, `expanded`, `onToggle` | Sticky vertical navigation with a bottom collapse/expand control. |
| `MobileNavigation` | `navigation`, `active` | Bottom navigation (64px) for the ≤900px shell. |
| `NavigationItem` | `entry`, `active` | Real `Link` with `aria-current`, or a disabled button while a destination is unavailable. |
| `navigation.mts` | — | `shellNavigation`, `activeNavigation`, `breakpointForWidth`, `defaultCollapsed`, `localizeNavigation`, `sidebarAttribute`. One config for both surfaces. |

Responsive contract: expanded at ≥1280px, compact at 901–1279px, mobile shell at ≤900px. Content uses a 24px/16px/16px gutter and no obsolete 1440px page wrapper. Collapse state is kept for the client session and the last desktop/tablet choice is restored from browser-local storage after a reload; there is no cookie, account or server persistence, and the mobile shell never adopts the rail preference.

## Home overview

`app/broker/home/` composes the Home panels from the shared components: `home-layout`, `invested-assets-panel`, `allocation-bar`, `positions-panel`, `market-panel` and the shared `asset-row`. Data still comes from the existing session-owned queries via `home-overview.tsx`; the components receive typed props. `home-view.mts` holds the pure state mapping, allocation gating and deterministic market selection, so it is covered by `node --test`.

Layout is content-aware through a container query on the Home content width (`@container home (min-width: 880px)`): two columns ≈65/35 with a 12px gap and natural heights, otherwise one column in the order heading → invested → positions → market. The allocation bar uses dedicated desaturated categorical tokens (`--ds-color-category-stock`, `--ds-color-category-etf`) and always pairs colour with a labelled legend.

## Portfolio allocation

`app/broker/portfolio/allocation-pie.tsx` renders the same gated allocation segments as a compact responsive SVG pie with a labelled legend and percentage text. It reuses the categorical tokens, normalizes geometry to the summed positive segments, and exposes the allocation as an accessible `role="img"` text alternative. The Home `allocation-bar` is unchanged.

## Component API

| Component | Key props | Notes |
| --- | --- | --- |
| `Surface` | `variant?: "primary" \| "secondary"`, `padding?: "none" \| "sm" \| "md" \| "lg"`, `bordered?`, `as?` | Soft 12px panel, no shadow. |
| `Button` | `variant`, `size`, `loading`, `fullWidth`, `leadingIcon`, `trailingIcon`, native button props | Pill action; loading also disables and exposes `aria-busy`. |
| `IconButton` | `label` (required), `icon`, `size`, `variant`, native button props | Circular control with a mandatory accessible name. |
| `Input` | `id` (required), `label`, `hint`, `error`, `leading`, `trailing`, `variant?: "outlined" \| "filled"`, native input props | Links label, hint and error through `aria-describedby` and `aria-invalid`; outlined uses a 1px boundary, filled uses a soft surface with a 1px bottom boundary. |
| `SegmentedControl<T>` | `options`, `value`, `onChange`, `label`, `disabled` | Controlled radiogroup with roving tabindex and arrow/Home/End keys; selected option uses a soft fill and weight 600. |
| `BuySellSelector` | `value`, `onChange`, `buyLabel`, `sellLabel`, `label` | Thin presentational composition; no trading logic. |
| `CompactControl` / `CompactControlGroup` | `selected`, `label`, children, `layout?: "compact" \| "fullWidth"` | Pill filter chips using `aria-pressed`; full-width distributes equal-width neutral pills with an 8px gap. |
| `FinancialText` | `tone`, `variant`, `trendLabel` | Tabular numerals; positive/negative also get a glyph and hidden label. |
| `Skeleton` | `width`, `height`, `radius`, `label` | Decorative by default; pulse disabled under reduced motion. |
| `StateMessage` | `kind`, `title`, `description`, `action` | Loading, empty, unavailable, error, stale and info; errors use `role="alert"`. |
| `Icon` | `name`, `size`, `className` | Inline stroke SVGs, always `aria-hidden`. |
| `Tabs<T>` | `label`, `options`, `value`, `onChange` | Controlled tablist with associated panels, unique IDs, roving focus and arrow/Home/End navigation. |
| `KeyValueList` | `items` | Semantic description list with wrapping values. |
| `InvestmentTicket` | identity, side, denomination, callbacks and localized labels | Presentational ticket for editing, review, processing, delayed verification, success and expiry. It performs no conversion, quotes or execution. |

Tabs use the soft secondary surface for the selected pill and primary text at weight 600, without an underline, in line with the Owner's direction. The fill alone does not meet 3:1 against the primary surface (1.18:1 in light mode), so it is a selected-state contrast limitation; selected text meets 4.5:1, selection is exposed through `aria-selected`, and keyboard focus has a separate visible indicator. The pre-existing selected-state contrast limitation for segmented controls and chips remains unchanged.

Selected segments and chips use the approved soft selected surface plus font-weight 600; labels stay perfectly centered with no icon, underline, reserved space or permanent outline. Keyboard focus remains a separate visible outline. The selected fill alone is below 3:1 against adjacent surfaces, so it is recorded as a known selected-state contrast limitation. Outlined inputs and outline actions use `--ds-color-border-strong`; the filled input keeps a minimal bottom boundary because its surface fill alone is insufficient non-text contrast. Full-width chips use the centralized `--ds-color-control-*` tokens. Panel borders remain subtle and decorative.

## Usage

```tsx
import { Button, BuySellSelector, FinancialText, Surface } from "@/components/ui";

<Surface padding="md">
  <FinancialText variant="headline">USD 12,500.00</FinancialText>
  <BuySellSelector
    value={side}
    onChange={setSide}
    buyLabel={t("designSystem.buy")}
    sellLabel={t("designSystem.sell")}
    label={t("designSystem.buySell.label")}
  />
  <Button fullWidth onClick={review}>
    {t("designSystem.ticket.reviewBuy")}
  </Button>
</Surface>
```

Pass localized copy from the consumer through props. Components do not import the i18n catalog, fetch data, use Privy/Solana/Jupiter/xStocks SDKs or hardcode application content.

## Login and 404

The login and recovery card lives in `app/auth/status.tsx` and composes `Surface`,
`Button`, `Skeleton` and `StateMessage`; its layout and token styling are in
`app/auth/auth.css`. The card is capped at 400px, has no border or shadow, and uses
the original horizontal SVG as a navy mask. The `/login` callback, session checks,
recovery actions and Privy configuration remain in their existing auth modules.

The installed Privy SDK supports `appearance.theme`, `accentColor` and a custom
React SVG/image logo. The brand logo uses the original SVG as a navy mask through
that supported logo element. The installed public config has no typography or
corner-radius option; preserve SDK defaults for those details and do not target
undocumented modal DOM/CSS. The modal's supported appearance retains the light
theme and navy accent.

The root `app/not-found.tsx` preserves localized copy and its existing
`/` link. `app/not-found.css` uses semantic background/text tokens
and a normal-flow footer mark so the content and logo cannot overlap on short
viewports. See [visual evidence](../evidence/auth-404-redesign/README.md).

## Adding or extending a component

1. Prefer composing existing primitives over adding new variants.
2. Add semantic tokens to `app/globals.css`; never add raw colors to `components/ui/ui.css`.
3. Use native semantics and forward the relevant native HTML attributes.
4. Keep pure state, keyboard and accessibility logic in `.mts` helpers so `node --test` can cover it.
5. Add a render test in `tests/design-system-components.test.mjs` and a focused logic test in `tests/design-system.test.mts`.
6. Export the component from `components/ui/index.ts` and demonstrate it in the specimen.

## Running the specimen locally

```sh
git fetch origin
git switch feat/design-system-foundation
npm ci            # committed lockfile; includes devDependencies
npm run dev
```

Open <http://localhost:3000/design-system> (or the port shown by Next). The specimen is development-only: a production build or `next start` returns 404. It has `robots: noindex, nofollow`, no navigation entry and no public deployment.

Use the Light/Dark selector for the scoped dark foundation. Repeatable screenshot parameters: `?theme=dark`, `?trade=sell`, `?pct=50`, `?unit=units`, `?focus=ds-focus-primary`, and section anchors such as `#ticket`, `#inputs`, `#segmented`, `#compact` and `#states`.

The specimen sets the root `color-scheme` to its active theme so native scrollbars follow the specimen; the previous value is restored on unmount and nothing is persisted. Chromium behavior was verified through the computed `color-scheme`; Safari/WebKit remote automation was not available in this environment, so native Safari scrollbar rendering was not independently captured.

The illustrative ticket's denomination follows the selected unit (USD or NSTx), and the Review button follows the selected side (Review buy / Review sell). It performs no conversion, quotes or execution.

The specimen is illustrative only. It requests no quotes, connects no wallet, submits no order and performs no financial calculation.
