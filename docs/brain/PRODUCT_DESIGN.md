# Product design and localization

## Approved visual direction

DeBro should feel like a modern investment platform, not a traditional banking portal or a cryptocurrency exchange. The approved direction is modern, clean, soft, neutral, sophisticated, professional and minimalist without sacrificing financial information density.

- Light neutral-gray application background with slightly lighter primary surfaces.
- Separate sections mainly through surface contrast and spacing. Use subtle borders only where they improve comprehension. Avoid heavy outlines, decorative shadows, nested cards and oversized decorative spaces.
- Institutional Navy `#141B3D` remains the primary brand color, reserved mainly for brand identity, primary actions, selected emphasis and specific interactive elements that need strong hierarchy.
- Ordinary headings, financial information and body content use neutral dark gray. Secondary information uses muted gray. Financial states use soft desaturated green and red.
- Rounded, soft controls; pill primary and secondary actions; neutral hover surfaces; clearly visible keyboard focus; compact financial controls; no layout shift between interaction states.
- Avoid crypto/Web3 aesthetics, neon colors, glassmorphism, decorative gradients, heavy shadows, overly saturated financial colors, oversized typography, large decorative spaces, generic AI-dashboard aesthetics and excessive institutional navy.

## Semantic design tokens

Single source of truth: `app/globals.css` (`--ds-*` custom properties), integrated with Tailwind through `@theme inline`. Shared components live in `components/ui/` and consume semantic tokens; `components/ui/ui.css` contains no raw colors.

### Light theme (default and only active application theme)

| Purpose | Value |
| --- | --- |
| Application background | `#F0F0F2` |
| Primary surface | `#FAFAFA` |
| Secondary surface | `#E6E7EB` |
| Institutional brand | `#141B3D` |
| Primary text | `#202124` |
| Secondary text | `#65676F` (approved `#777982` adjusted for AA) |
| Primary action background / foreground | `#141B3D` / `#FFFFFF` |
| Buy active surface / foreground | `#D8EBE0` / `#32674D` |
| Sell active surface / foreground | `#F2DFE1` / `#9E454F` (approved `#A34B55` adjusted for AA) |
| Subtle border | `#DDDFE4` |
| Control boundary (input/outline) | `#767981` (approved `#C4C6CD` adjusted for non-text AA) |
| Selected state | Soft filled surface + weight 600, without underline, icon or permanent outline |
| Focus indicator | `#315FBD` |
| Allocation stock / ETF | `#64739A` / `#B8C5D6` (light and dark; dedicated categorical, never green/red, always paired with a labelled legend) |

Documented AA adjustments: secondary text `#777982` measured 3.51–4.16:1 on approved light surfaces and was replaced with `#65676F` (4.56–5.40:1). Sell foreground `#A34B55` measured 4.44:1 on `#F2DFE1` and was replaced with `#9E454F` (4.80:1). The control boundary `#C4C6CD` was replaced with `#767981` (dark `#4A4E57` with `#9A9DA6`). Selected segments and chips use the approved soft fill plus font-weight 600 only. Per final Owner direction the underline was removed, with no icon or permanent outline added; because the selected fills alone measure 1.14–1.65:1 against adjacent surfaces, this is recorded as a selected-state contrast limitation rather than a passing non-text cue. Full-width percentage chips add neutral pill surfaces: `#F0F0F2`/`#DDDFE4` with `#65676F`/`#202124` text in light and `#292B32`/`#383B42` with `#A4A7B0`/`#F5F5F6` text in dark. The filled input uses the secondary surface with a minimal 1px bottom boundary because the fill alone is only about 1.09:1 against the page; the invalid state keeps an error-colored bottom boundary. All audited text, focus and boundary pairs pass WCAG AA; the selected-state limitation and updated counts are recorded in the evidence index. The allocation categorical pair (`#64739A` stock / `#B8C5D6` ETF) is deliberately not green or red (reserved for financial performance and semantic states). Against the light panel surface `#FAFAFA` the stock fill measures 4.51:1 and the ETF fill 1.68:1, and the two fills differ by 2.69:1; the bar therefore always carries a labelled legend (names and percentages) plus a 2px surface-coloured separator, so the allocation never relies on colour alone.

### Dark theme foundation

Dark values exist only inside the development specimen (`.ds-specimen[data-theme="dark"]`). They are not applied to `:root`, not driven by `prefers-color-scheme` and not persisted.

| Purpose | Value |
| --- | --- |
| Application background | `#15171C` |
| Primary surface | `#202228` |
| Secondary surface | `#303239` |
| Institutional brand | `#141B3D` |
| Primary text | `#F5F5F6` |
| Secondary text | `#A4A7B0` |
| Primary action background / foreground | `#E9EBF2` / `#141B3D` |
| Buy active surface / foreground | `#294C3D` / `#A5D7BB` |
| Sell active surface / foreground | `#553239` / `#F1AFB5` |
| Subtle border | `#363940` |
| Control boundary (input/outline) | `#9A9DA6` |
| Selected state | Soft filled surface + weight 600, without underline, icon or permanent outline |
| Focus indicator | `#8AB4F8` (derived; approved palette has no dark focus) |

Hover, active, focus, disabled, loading, positive, negative, warning, error and selected-state tokens are defined for both themes.

### Geometry and spacing

Panel radius 12px; input 10px; compact container 8px; small structural control 6px; action button, segmented control and chip 9999px (pill); circular icon button 50%. Pill geometry is not applied to tables, dialogs, asset logos or structural containers.

Spacing scale: 4, 8, 12, 16, 20, 24, 32, 40, 48px. Spacing establishes hierarchy while keeping information compact but comfortable.

### Typography

Preserve the locally bundled Inter Variable font and the PR #111 foundation.

| Element | Size | Weight |
| --- | --- | --- |
| H1 desktop / mobile | 32px / 28px | 600 |
| H2 desktop / mobile | 20px / 18px | 600 |
| H3 desktop / mobile | 18px / 17px | 600 |
| Body | 16px | 400 |
| Secondary text | 14px | 400 |
| Auxiliary text | 13px | 400 |
| Financial table text | 14–15px | 400–500 |
| Table headings | 13px | 500 |
| Input text | 16px | 400 |
| Button text | 15px | 500–600 |
| Financial headline values | 32–40px | 500 |

Use tabular numerals for financial amounts and quantities, monospace for technical identifiers, moderate weights, and size/weight/spacing/color together for hierarchy. Do not introduce informational text below 13px. Preserve localization-aware number formatting.

## Shared UI architecture

`components/ui/` contains presentational, strongly typed React components with composable APIs: Surface, Button, IconButton, Input, SegmentedControl, BuySellSelector, CompactControl, FinancialTable, SortableColumnHeader, Pagination, Disclosure, FinancialText, Skeleton, StateMessage and Icon. They use native HTML semantics and semantic tokens, forward relevant native attributes, expose accessible names and keep localization copy in the consumer. They never fetch data, use authentication, wallets, Privy, Solana Kit, Jupiter or xStocks SDKs, or perform financial operations.

`Input` supports an `outlined` default and a tokenized `filled` variant for search and financial controls; the filled variant uses a minimal 1px bottom boundary instead of a surrounding outline. `CompactControlGroup` supports intrinsic `compact` and equal-width `fullWidth` layouts; the illustrative ticket uses `fullWidth`. Selected segments and chips use a centered label with a soft fill and weight 600, with no icon, underline or permanent outline, while keyboard focus remains a separate visible outline. The specimen sets the root `color-scheme` to its active theme so native scrollbars follow the specimen; the previous value is restored on unmount, and nothing is persisted or applied to other routes. The illustrative ticket denomination and review label follow the selected unit and side (USD/NSTx, Review buy/Review sell) without conversion, quotes or execution.

Light is the only active application theme. The dark foundation is scoped to the local, development-only `/design-system` specimen. There is no global theme switch, OS activation or persistence. The specimen returns 404 in production and has no navigation entry.

## Research market data and investment experience

On `gecko`, Home market discovery, Discover, research Asset Detail and Global Search share the authenticated CoinGecko-backed market-data query. Research links explicitly select Solana Mainnet; existing portfolio links and holdings remain on Devnet. The existing layouts and TradingView chart integration are retained. The Mainnet asset detail ticket offers indicative Buy/Sell previews. Devnet asset detail continues to show trading unavailable. Unknown classifications appear in All only. CoinGecko prices are indicative and not executable prices; on gecko-mainnet they may support indicative portfolio valuations with explicit freshness and source. Token statistics describe the tokenized asset. This describes the existing research and frozen submission environments. On `development`, assess changes with Devnet or offline fixtures and follow the [web market-data migration](../jupiter-market-data-migration.md). The layout and copy notes below record the earlier Devnet design baseline.

### Buy/Sell investment ticket

The Mainnet detail page reuses InvestmentTicket, BuySellSelector, Input,
CompactControlGroup, FinancialText, KeyValueList, Button, Surface and
StateMessage. Buy accepts an amount in USDC. Sell accepts xStock quantity.
The ticket uses the same surface for review and restores focus to the amount
field on Back. English copy and the countdown use the application catalog.
Dark palette verification uses the existing specimen tokens locally.

The market order review shows a freshly priced ExactIn amount, effective
estimated unit price, estimated output and an indicative minimum when
meaningful. Settlement is labeled USDC. The review explains the xStock
exposure and shareholder-rights distinction. A balance is unavailable
without fresh evidence for a selected compatible wallet. Percentage
shortcuts require that evidence. On read-only branches the review disables confirmation and explains indicative availability. On the frozen Privy-authenticated `gecko-mainnet` deployment, the executable review presents verified user-authorized terms and allows explicit user signing and managed execution under the current integration contract. Show real pending and finalized outcomes; distinguish indexed holdings from spendable funds.

## Progressive redesign

Canonical broker routes are `/` (Home), `/discover`, `/portfolio`,
`/assets/[id]` and `/login`. The internal presentation module is `app/broker/`;
route files remain in `app/(application)/`. The four legacy `/design-preview`
patterns may redirect temporarily, but no internal navigation or browser script
uses them.

The Design System foundation (tokens and shared components), the Application Shell (header, sidebar, mobile navigation and content area), Home, Discover, Asset Detail, Portfolio, Login and 404 are implemented. The redesign retained the approved layouts and shared components; later integrations supply real data and branch-specific trading behavior. Keep existing visual identity unless the Owner requests changes.

The final responsive, accessibility and consistency pass is complete. It preserves
the approved compositions and the existing shared-component contracts, and
records only evidence-backed limitations. Browser coverage is stored in
[redesign final polish evidence](../evidence/redesign-final-polish/README.md).

### Login and 404 (implemented)

- Login uses a centered, borderless 400px maximum-width `Surface` on `--ds-color-bg`, with the original horizontal DeBro SVG masked in brand navy, 26px heading, centered 14px description, full-width primary pill and a compact 12px development/trading disclosure. The development notice says `Development environment. Trading is unavailable.` The flow, callbacks and authentication-state recovery remain owned by the existing Privy integration.
- Privy's installed `appearance` configuration officially supports the light theme, navy accent and an image/SVG React logo. Its public configuration does not expose a font-family or pill-radius option; retain Privy's defaults for those properties rather than styling SDK internals.
- Authentication loading keeps the full-page skeleton and uses shared `Skeleton`, `Surface`, `Button` and `StateMessage` components. Recovery screens hide private content and preserve their existing retry, logout and redirect actions.
- The root 404 keeps its localized message and `/` link, uses the semantic application background, a 144px/96px responsive number and a 96px/80px navy SVG mark. Its natural document flow keeps the bottom mark separate from content on short viewports and allows scrolling.
- Browser evidence and focused measurements are recorded in [auth/404 redesign evidence](../evidence/auth-404-redesign/README.md).

### Asset Detail

The authenticated asset page composes a research panel, an investment ticket, market information and account activity. Its container-aware layout stacks these panels on narrow content widths; on wider layouts the right column sticks below the shell header when it fits, otherwise the ticket remains visible while Market info scrolls in the remaining space, and neither sticks if the ticket cannot fit. Research uses reviewed TradingView mappings and issuer catalog descriptions; holdings reuse the session-owned portfolio and indicative-price queries. The ticket's behavior follows the applicable environment and verified available funds. Read-only environments offer indicative previews where supported; the frozen Privy-authenticated `gecko-mainnet` deployment offers real Buy/Sell with explicit consent. Show actual order and transaction history where supported, never simulated receipts. Visible stale and verification states remain separate from the collapsed metadata disclosures.

### Home overview (implemented)

Authenticated Home (`/`) is a compact `Home` heading plus three panels composed from the existing portfolio, catalog and indicative-reference-price queries. No new financial logic is introduced.

- **Invested assets**: muted label, USD value (headline 40px/32px, weight 500, tabular), checked timestamp and an optional thin 8px segmented allocation bar with a labelled legend (stocks/ETFs) shown only when every holding has a compatible indicative value and a known classification. Confirmed absence shows `$0.00`; partial, unavailable or stale valuations show an unavailable state and withhold the total instead of a partial subtotal.
- **Your positions**: `Your positions` + `View portfolio`, up to five real positions (logo/fallback, symbol, name, exact quantity, USD value, asset-detail links). An unpriced position renders an em dash (muted, right-aligned) announced as `Value unavailable`, never a zero. The empty state uses the approved copy (`Start building your portfolio`) and an `Explore assets` pill to Discover. Retrieval failures show `Your positions are unavailable.` with `Open Portfolio to retry.`, never an empty portfolio.
- **Explore the market**: `Explore the market` heading (no subtitle), up to four deterministically selected verified stock/ETF assets with indicative reference prices, asset-detail links, a collapsed native `Indicative USD prices` disclosure (`Reference prices only, not executable quotes. Source timestamps are not provided.`), and catalog unavailable/stale handling. No recommendations, movers, charts or fabricated prices. Unpriced rows render an em dash announced as `Price unavailable`.
- Layout is content-aware: two columns (≈65/35, 12px gap, top-aligned, natural heights) only when the Home content is wide enough (container query ≥880px), otherwise one column in the order heading → invested → positions → market. No page-wide fixed maximum width; existing shell gutters and mobile bottom-nav clearance are preserved.

**Deferred enhancement — upcoming corporate actions.** A future compact Home section listing upcoming corporate actions for supported assets is recorded here as deferred and is not implemented, contracted, plumbed or reserved space for in this milestone. Potential future data source: <https://docs.xstocks.fi/apis/openapi/corporate-actions/list_public_corporate_actions_upcoming>.

### Discover (implemented)

The authenticated Discover page (`/discover`) is one primary panel using the existing catalog, indicative-reference-price and session-authorization behavior. No new financial logic is introduced.

- Panel: shared `Surface` with a 12px radius and 16px padding, 12px section spacing and semantic light tokens. There is no additional page-wide maximum width.
- Toolbar: compact `CompactControlGroup` pills (`All assets`, `Stocks`, `ETFs`), a filled 260x40 search input with a search icon and a visually hidden accessible label, and a 40px circular `Refresh market data` icon button. At panel widths of 680px or more the filters and controls share one row; below 680px the filters take the first row and the full-width search plus refresh take the second.
- Table: exactly four columns — Asset 46% left, Type 16% left, Market 22% left and Price 16% right with tabular numerals. Header 40px, rows at least 56px, 32px logos, 14px/500 tickers, 13px muted names, 14px muted Type/Market, 15px/500 Price, subtle horizontal separators, no vertical borders or alternating rows. Sorting is available for Asset, Type and Market, with the arrow shown only on the active column. Price sorting is temporarily disabled because reference prices are page-scoped; legacy `price`/`change` sort URLs normalize to Asset ascending. Missing values render a muted em dash with an accessible description and are never zero.
- Mobile: below a 680px panel width the table becomes an Asset/Price list (identifier, muted `Type · Market` line, right-aligned price) with a native six-option sorting selector: `Asset: A–Z`, `Asset: Z–A`, `Type: A–Z`, `Type: Z–A`, `Market: A–Z`, `Market: Z–A`. The selector is a 36px pill on the secondary surface with 13px/500 text, the native dropdown arrow, a visible focus outline and only a minimal bottom boundary. Rows whose Type and Market are both unavailable omit the visible secondary line and its reserved space while retaining the accessible description; a row with either value shows it, and both values keep the middle dot. Desktop and mobile share the same rows, sort state and column definitions; the hidden projection is removed from the accessibility tree.
- Pagination: 25 assets, URL-backed, inside the panel footer. With multiple pages it shows the actual visible range (`1–25 of 142 assets`) and circular previous/next icon buttons with correct disabled states; a single page shows only the localized actual count (`1 asset` or `12 assets`) and hides both navigation buttons and the page indicator.
- Disclosure: exactly one native collapsed `Market data information` disclosure at the bottom of the panel. Expanded it shows the catalog source and environment, the catalog checked time explicitly labelled as a catalog check time rather than a price timestamp, the reference-price caveat and the market-identifier note. Failures and staleness are never hidden inside it.
- States: skeleton rows match the final table; filtered empty uses `No assets found` with `Reset filters`; a successfully loaded but genuinely empty catalog uses `No assets available`; retrieval failure uses a neutral `Market data unavailable` with `Retry` and no zero count; stale data shows a compact visible warning. Existing asset visibility, verification and detail navigation are preserved.
- `FinancialTable`, `SortableColumnHeader`, `Pagination` and `Disclosure` are shared in `components/ui/`; Discover keeps its column definitions, state mapping and data orchestration. The legacy Portfolio table remains on its existing implementation until that milestone.

## Existing constraints

- Brand anchor: Institutional Navy `#141B3D`. Reuse the three approved original DeBro SVGs (icon, horizontal wordmark and vertical wordmark) and preserve their exact paths and geometry.
- Responsive desktop/mobile, keyboard accessible, with explicit loading, empty, stale, error, unavailable and read-only states.
- All visible copy, validation errors and accessibility labels come from i18n message catalogs using stable keys. Initial locale `en` only; locale-aware numbers, currency, dates, plurals and time zones.
- USD is the initial display currency; never silently convert or substitute financial amounts.
- Review actual browser screenshots early. Do not defer visual acceptance until trading features are implemented.
