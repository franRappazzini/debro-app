# EDGAR observation normalization

`lib/edgar/normalization` consumes the validated #203 Company Facts and Submissions contract, with an explicit issuer CIK and as-of filing cutoff. The registry records US GAAP concept candidates, units, duration/instant type, additive behavior and reporting scope. Consolidated `ProfitLoss`, consolidated equity including noncontrolling interests, and broad productive-asset purchases are not silently substituted for parent net income/equity or PP&E. Revenue concepts with different reported values in the same period are conflicts, not summed. An absent tag, an unsupported unit, an unresolved filing, a fiscal gap or an ambiguous boundary remains missing.

Annual boundaries require a supported 10-K, 20-F or 40-F annual filing report date and one consistent observed 330–380-day start; quarter boundaries use adjacent reported dates, including 52/53-week years. Without an annual anchor, a 10-Q supplies an instant date and a standalone duration only when supported facts establish its start; no fiscal quarter is invented. A fiscal label is emitted only when the matching annual filing and exact duration observation establish it; a label or SEC frame alone never establishes an economic period. Period history is retained, including observations preceding the visible five annual/eight quarterly windows. Instant values are never subtracted. Additive quarter reconstruction requires compatible unit, concept and exact boundary, safe integer arithmetic and operands evidenced in the same filing; when those conditions do not hold, the result remains missing. This conservative rule can leave Q4 unavailable even when an analyst could reconcile it with additional evidence.

For each concept and period, the latest eligible filed observation at or before the cutoff is selected. Same-date disagreements or conflicting candidate tags are explicit conflicts. Earlier observations are retained in history. The latest changed value and reported per-share observations are shown with their comparability limitation in the evidence. Changes across periods are not computed when revision comparability is unverified; per-share observations are not used as preferred-share values or assumed split-adjusted. A lone zero in the generic Revenues tag is not sufficient evidence of total revenue without corroboration.

## SEC source evidence

The bounded offline fixtures in `tests/fixtures/edgar/normalization/` were derived from the SEC Company Facts and Submissions endpoints recorded in each fixture on 2026-12-08; they retain filing accessions, dates, source values and a lookback beyond the visible windows. Full raw payloads are not included. The following 10-K inline-XBRL statement contexts were independently checked on 2026-12-08, excluding dimensional contexts. Values below are USD as reported after applying each filing's scale, with no financial calculation:

| Issuer | 10-K and exact period | Verified tag and value |
| --- | --- | --- |
| AAPL | [2026-09-26](https://www.sec.gov/Archives/edgar/data/320193/000032019326000026/aapl-20260926.htm), 2025-09-28–2026-09-26 | Revenue excluding assessed tax: 478,834,000,000 |
| NVDA | [2026-01-25](https://www.sec.gov/Archives/edgar/data/1045810/000104581026000021/nvda-20260125.htm), 2025-01-27–2026-01-25 | Revenues: 215,938,000,000 |
| TSLA | [2025-12-31](https://www.sec.gov/Archives/edgar/data/1318605/000162828026003952/tsla-20251231.htm), 2025-01-01–2025-12-31 | Revenue excluding assessed tax: 94,827,000,000 |
| MSFT | [2026-06-30](https://www.sec.gov/Archives/edgar/data/789019/000119312526323660/msft-20260630.htm), 2025-07-01–2026-06-30 | Revenue excluding assessed tax: 331,839,000,000 |
| CRWD | [2026-01-31](https://www.sec.gov/Archives/edgar/data/1535527/000153552726000010/crwd-20260131.htm), 2025-02-01–2026-01-31 | NetIncomeLoss: −162,502,000 |

NVIDIA's broader productive-assets tag is not treated as PP&E. CrowdStrike's including-assessed-tax revenue tag is not treated as equivalent to the excluding-tax tag without evidence. All EPS/share series and changed filing values retain explicit comparability limitations.
