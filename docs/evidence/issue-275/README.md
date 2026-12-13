# Asset Detail research hierarchy

Each before/after pair uses the same synthetic response. The before render uses the `gecko-mainnet` merge commit for #279 (`b56fb47b`). Chromium captured the screenshots at the viewport widths below.

| CSS viewport | Financials before | Financials after | Other primary and research panels |
| --- | --- | --- | --- |
| 1440 × 1030 | [Before](before-1440-research.png) | [After](after-1440-research.png) | [Chart](after-1440-chart.png) · [Filings](after-1440-filings.png) · [About](after-1440-about.png) |
| 1280 × 1030 | [Before](before-1280-research.png) | [After](after-1280-research.png) | [Chart](after-1280-chart.png) · [Filings](after-1280-filings.png) · [About](after-1280-about.png) |
| 390 × 900 | [Before](before-390-research.png) · [Trend](before-390-trend.png) | [After](after-390-research.png) · [Trend](after-390-trend.png) · [Long metric](after-390-long-metric.png) | [Chart](after-390-chart.png) · [Filings](after-390-filings.png) · [About](after-390-about.png) |
| 320 × 900 | [Before](before-320-research.png) · [Trend](before-320-trend.png) | [After](after-320-research.png) · [Trend](after-320-trend.png) · [Long metric](after-320-long-metric.png) | [Chart](after-320-chart.png) · [Filings](after-320-filings.png) · [About](after-320-about.png) |

The Asset Detail primary tabs use a scoped navy underline and a shared divider. The selected panel starts 16 CSS pixels below the tab strip. Research uses the existing neutral tabs for Financials and Filings. The reporting period and SEC freshness sit with Key metrics. The Historical trend has its own divider, wrapping categories, and a native metric picker with a wrapping visible value.

Chromium and WebKit exercised Chart, About, Financials, and Filings at all four widths. The runs covered all reporting periods and trend categories, a long company name and metric label, partial Annual and Quarterly data, a missing latest value, exact chart values, the evidence dialog, and canonical SEC links. The document width stayed within the viewport. At 320 and 390, the financial tables scrolled locally and the investment ticket stacked below research. At 1280 and 1440 the 340px ticket remained in the sticky side column. Primary navigation stayed at the same document position across tab changes. Switching trend categories and the selected metric kept the chart at the same document position in each viewport. See the [browser measurements](browser-checks.json).

The local harness bundles the repository's Asset Detail, shell, research, charts, ticket, and CSS for a real browser. It supplies a synthetic session and market response, intercepts the fundamentals endpoint with fixture data, and substitutes a placeholder inside the TradingView embed. The browser verifies the frame layout and its mount on returning to Chart. Live provider rendering, authenticated Mainnet behavior, and Owner visual acceptance are outside this evidence.
