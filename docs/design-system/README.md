# DeBro Design System

Foundation for the approved DeBro visual direction. Components are presentational, token-driven, strongly typed and independent of application pages, authentication, wallets and financial logic.

## Where things live

| Path | Purpose |
| --- | --- |
| `app/globals.css` | Semantic `--ds-*` tokens (light defaults, specimen-scoped dark foundation), spacing, radius and typography. |
| `components/ui/ui.css` | Shared component styles; consumes only semantic tokens and contains no raw colors. |
| `components/ui/` | Typed React components and pure logic helpers. |
| `components/ui/index.ts` | Public barrel for the shared UI API. |
| `app/design-system/` | Development-only interactive specimen (`/design-system`). |
| `docs/evidence/design-system-foundation/` | Browser screenshots, contrast results and validation evidence. |

## Component API

| Component | Key props | Notes |
| --- | --- | --- |
| `Surface` | `variant?: "primary" \| "secondary"`, `padding?: "none" \| "sm" \| "md" \| "lg"`, `bordered?`, `as?` | Soft 12px panel, no shadow. |
| `Button` | `variant`, `size`, `loading`, `fullWidth`, `leadingIcon`, `trailingIcon`, native button props | Pill action; loading also disables and exposes `aria-busy`. |
| `IconButton` | `label` (required), `icon`, `size`, `variant`, native button props | Circular control with a mandatory accessible name. |
| `Input` | `id` (required), `label`, `hint`, `error`, `leading`, `trailing`, native input props | Links label, hint and error through `aria-describedby` and `aria-invalid`. |
| `SegmentedControl<T>` | `options`, `value`, `onChange`, `label`, `disabled` | Controlled radiogroup with roving tabindex and arrow/Home/End keys. |
| `BuySellSelector` | `value`, `onChange`, `buyLabel`, `sellLabel`, `label` | Thin presentational composition; no trading logic. |
| `CompactControl` / `CompactControlGroup` | `selected`, `label`, children | Pill filter chips using `aria-pressed`. |
| `FinancialText` | `tone`, `variant`, `trendLabel` | Tabular numerals; positive/negative also get a glyph and hidden label. |
| `Skeleton` | `width`, `height`, `radius`, `label` | Decorative by default; pulse disabled under reduced motion. |
| `StateMessage` | `kind`, `title`, `description`, `action` | Loading, empty, unavailable, error, stale and info; errors use `role="alert"`. |
| `Icon` | `name`, `size`, `className` | Inline stroke SVGs, always `aria-hidden`. |

Selected segments and chips use a 1px inset `--ds-color-selected-border` ring, and inputs/outline actions use `--ds-color-border-strong`, so interactive component boundaries and selected states meet WCAG 1.4.11 non-text contrast. Panel borders remain subtle and decorative.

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
    {t("designSystem.ticket.review")}
  </Button>
</Surface>
```

Pass localized copy from the consumer through props. Components do not import the i18n catalog, fetch data, use Privy/Solana/Jupiter/xStocks SDKs or hardcode application content.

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

Use the Light/Dark selector for the scoped dark foundation. Repeatable screenshot parameters: `?theme=dark`, `?trade=sell`, `?pct=50`, `?focus=ds-focus-primary`, and section anchors such as `#ticket` and `#states`.

The specimen is illustrative only. It requests no quotes, connects no wallet, submits no order and performs no financial calculation.
