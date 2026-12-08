import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildFundamentals } from "../../lib/edgar/fundamentals/engine.mts";
import { compactFundamentals } from "../../lib/edgar/snapshots/compact.mts";
import { hasMode, isReported, metricUnit, periodAxis, periodLabel, seriesFor, statementMetrics } from "../../lib/edgar/snapshots/view.mts";
import type { Mapping } from "../../lib/edgar/identity.mts";

const x = JSON.parse(await readFile(new URL("../fixtures/edgar/normalization/aapl.json", import.meta.url), "utf8"));
const mapping: Mapping = {
  security: { assetId: "aaplx", issuerId: "xstocks", underlyingSymbol: "AAPL", underlyingIsin: "US0378331005", classification: "stock", exchange: "NASDAQ" },
  status: "verified",
  eligible: true,
  reason: "fixture",
  registrant: { cik: x.facts.cik, name: x.facts.entityName, entityType: "operating", fiscalYearEnd: "0926" },
};
const data = compactFundamentals(buildFundamentals({ mapping, facts: x.facts, submissions: x.submissions, asOf: "2026-12-08", fetchedAt: "2026-12-08T19:00:00Z" }));

test("compact fundamentals resolve to chronological fiscal series with units", () => {
  assert.ok(hasMode(data, "annual") && hasMode(data, "quarterly") && hasMode(data, "ttm"));
  const series = seriesFor(data, "annual");
  const axis = periodAxis(series, statementMetrics.income);
  assert.equal(axis.length, 5);
  assert.equal(series.revenue.length, 5);
  assert.equal(series.revenue.at(-1)?.value, 478834000000);
  assert.equal(metricUnit(data, "revenue"), "USD");
  assert.equal(metricUnit(data, "dilutedEps"), "USD/shares");
  const labels = series.revenue.map((point) => periodLabel(point.period));
  assert.ok(labels.every((label) => label.length > 0));
  assert.equal(new Set(labels).size, labels.length);
  assert.ok(series.revenue.every(isReported));
  const gaps = Object.values(series).flat().filter((point) => point.value === null);
  assert.ok(gaps.length > 0);
  assert.ok(gaps.every((point) => !isReported(point)));
});

test("quarterly and TTM views stay bounded and keep their period kind", () => {
  const quarters = seriesFor(data, "quarterly");
  assert.ok(periodAxis(quarters, statementMetrics.income).length <= 8);
  const ttm = seriesFor(data, "ttm");
  assert.ok(ttm.revenue.length > 0);
  assert.ok(ttm.revenue.every((point) => point.period.kind === "ttm"));
});

test("fiscal labels come from evidence and fall back to explicit dates", () => {
  assert.equal(periodLabel({ kind: "annual", start: "2025-09-28", end: "2026-09-26", fiscalYearEnd: "0926", fiscalLabel: "FY2026", quarter: null }), "FY2026");
  assert.equal(periodLabel({ kind: "quarter", start: null, end: "2026-07-26", fiscalYearEnd: null, fiscalLabel: null, quarter: 2 }), "Jul 2026 Q2");
  assert.equal(periodLabel({ kind: "ttm", start: null, end: "2026-06-27", fiscalYearEnd: null, fiscalLabel: null, quarter: null }), "TTM Jun 2026");
});
