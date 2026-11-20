# Product design and localization

- Professional broker UX inspired by traditional investing platforms: clear navigation, dense-but-readable asset tables, holdings, detail views and understandable trading flows.
- Responsive desktop/mobile, keyboard accessible, with explicit loading, empty, stale, error, unavailable and read-only states.
- Brand anchor: **Institutional Navy `#141B3D`**. Reuse the **three approved original DeBro SVGs** (icon, horizontal wordmark and vertical wordmark); preserve their exact paths and geometry. Obtain the originals before visual implementation; do not redraw from imagination.
- Default light theme; support dark theme architecture without unnecessary design overhead.
- Review actual browser screenshots early in Phase 2. Do not defer visual acceptance until trading features are implemented.
- All visible copy, validation errors and accessibility labels come from i18n message catalogs using stable keys. Initial locale `en` only; locale-aware numbers, currency, dates, plurals and time zones. Adding languages later should not require rewriting pages.
- USD is initial display currency, not a presumption about an asset's settlement token. Never silently convert or substitute financial amounts.
