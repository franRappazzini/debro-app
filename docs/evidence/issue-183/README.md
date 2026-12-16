# Issue #183 — verified chart coverage

## Outcome

All 108 assets in the current `verified-assets.snapshot.json` now have a reviewed
TradingView chart mapping for the private `gecko-mainnet` research detail:

- 106 assets prefer a verified Kraken xStock spot chart.
- 108 assets have a verified traditional underlying chart.
- `MAx` and `SHEINx` have no Kraken spot pair at review; both use their verified
  underlying chart and are clearly labeled as underlying, not token, data.
- The four assets named in the issue resolve as follows:

| Asset | Preferred chart | Underlying fallback |
| --- | --- | --- |
| AMDx | `KRAKEN:AMDXUSD` | `NASDAQ:AMD` |
| AMZNx | `KRAKEN:AMZNXUSD` | `NASDAQ:AMZN` |
| BRK.Bx | `KRAKEN:BRKBXUSD` | `NYSE:BRK.B` |
| KOx | `KRAKEN:KOXUSD` | `NYSE:KO` |

The app data is `app/broker/verified-chart-mappings.json`. The detailed provider
record, candidates and notes are in [symbol-verification.json](symbol-verification.json).

## Method

Each symbol was resolved through TradingView's public symbol-search v3 endpoint,
not inferred from a URL:

- A token chart requires an exact `Kraken` **spot** result whose symbol is the
  normalized xStock ticker plus `USD` and whose currency is `USD`.
- An underlying chart requires the exact issuer underlying ticker on a US listing
  (`NASDAQ`, `NYSE`, `AMEX`), preferring the primary listing. The numeric `HKEX:625`
  listing is used for `SHEINx` because that is the issuer's underlying symbol.
- The search result's description, exchange, instrument type and source URL are
  retained in the evidence file. No prices are captured or used by the app.

Documented provider notes:

- `MAx` has no Kraken `MAXUSD` spot pair; the previous `MAXUSD` page is an unrelated
  discontinued crypto symbol. The app shows `NYSE:MA` as underlying only.
- `SHEINx` has no Kraken spot pair. Its `HKEX:625` mapping resolves, but the embedded
  widget itself reports “This symbol is only available on TradingView.” The app keeps
  the provider's honest limitation and the external TradingView link.
- TradingView reports different provider ISINs than the issuer for `AZNx`, `HONx`,
  `LINx` and `XOMx`. The exchange-qualified symbols and descriptions match the
  issuer's underlying; the differences are recorded as provider metadata drift.

## UI behavior

- `research-detail.tsx` now looks up a complete verified mapping by exact
  `assetId` + mint + underlying ISIN. A changed mint or ISIN drops the mapping
  instead of showing a stale chart.
- The xStock chart is preferred by default. When both charts exist, the labeled
  source switch remains available. The underlying label explicitly says it is not
  the xStock token.
- The chart panel states that TradingView controls symbol/data availability and
  keeps the external chart link. An embed mount is not treated as proof of rendered
  data, and no chart price is copied into quotes, valuations or execution.
- The error state offers Retry and, for a token chart with an underlying mapping,
  a verified “Use underlying chart” action.
- The existing cross-origin iframe sandbox, pinned widget origin, inert `srcdoc`
  wrapper and no-referrer policies are unchanged.

## Verification

- `npm test`: 467 tests, 451 pass, 16 skipped (existing platform/runtime skips).
  New tests cover full-registry mapping coverage, the four named assets, the two
  documented token gaps, exact symbol identity, mint/ISIN invalidation and
  token-preferred/underlying-fallback choice.
- `npm run typecheck`: pass.
- `npm run lint`: pass.
- `npm run build`: pass (Next.js 16.4.6 production build).
- `node scripts/check-verified-chart-coverage-browser.mjs <page>` against the
  synthetic authenticated server: 8 representative desktop/mobile states passed.
  [Results](browser-checks.json).

Real widget captures (not outer-iframe-load claims):

- [AMDx token chart, 1440](token-amdx-1440.png), [390](token-amdx-390.png)
- [AMZNx token chart, 1440](token-amznx-1440.png)
- [BRK.Bx token chart, 1440](token-brk.bx-1440.png)
- [KOx token chart, 1440](token-kox-1440.png)
- [MAx underlying chart, 1440](underlying-max-1440.png)
- [SHEINx underlying chart with provider limitation, 390](underlying-sheinx-390.png)
- [AAPLx explicit underlying switch, 1440](underlying-aaplx-1440.png)

The browser check also asserts the widget origin, both sandbox attributes, the
no-referrer policies, zero scripts in the local wrapper and no horizontal overflow
at 1440/390. It reads the widget symbol from the pinned embed URL; the screenshots
confirm the provider rendered candlesticks for the named assets. TradingView owns
data-level availability, so an embed or iframe load is not recorded as price-data
success.

## Limitations

- The audit records provider symbols at the review date. TradingView can change
  listings, exchange metadata or embed availability; the app shows the provider's
  own unavailable state and always links to TradingView.
- `SHEINx` is a provider-documented embed limitation, not a missing app mapping.
- No new chart provider, synthetic chart data, price ingestion, registry change,
  trading change or sandbox weakening was introduced.
