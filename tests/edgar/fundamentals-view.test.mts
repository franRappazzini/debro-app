import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { buildFundamentals } from "../../lib/edgar/fundamentals/engine.mts";
import { compactFundamentals } from "../../lib/edgar/snapshots/compact.mts";
import { hasMode, isReported, metricUnit, periodAxis, periodAxisLabel, periodLabel, seriesFor, statementMetrics, type SeriesPoint } from "../../lib/edgar/snapshots/view.mts";
import { en } from "../../lib/i18n/catalogs/en.mts";
import type { Mapping } from "../../lib/edgar/identity.mts";

const fixtures = ["aapl", "msft", "nvda", "tsla", "crwd"];

function mappingFor(x: { facts: { cik: string; entityName: string } }): Mapping {
  return {
    security: { assetId: "fixture", issuerId: "xstocks", underlyingSymbol: "FIX", underlyingIsin: null, classification: "stock", exchange: "NASDAQ" },
    status: "verified",
    eligible: true,
    reason: "fixture",
    registrant: { cik: x.facts.cik, name: x.facts.entityName, entityType: "operating", fiscalYearEnd: "0926" },
  };
}

async function load(name: string) {
  const x = JSON.parse(await readFile(new URL(`../fixtures/edgar/normalization/${name}.json`, import.meta.url), "utf8"));
  return compactFundamentals(buildFundamentals({ mapping: mappingFor(x), facts: x.facts, submissions: x.submissions, asOf: "2026-12-08", fetchedAt: "2026-12-08T19:00:00Z" }));
}

const data = await load("aapl");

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

const productionFormat = (end: string) => {
  const date = end ? new Date(`${end}T00:00:00Z`) : null;
  return date && !Number.isNaN(date.getTime())
    ? new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", day: "numeric", timeZone: "UTC" }).format(date)
    : end;
};

test("production chart labels and row headers are unique for every series, fixture and mode", async () => {
  for (const name of fixtures) {
    const fixture = await load(name);
    for (const mode of ["annual", "quarterly", "ttm"] as const) {
      const series = seriesFor(fixture, mode);
      for (const [id, points] of Object.entries(series)) {
        const labels = points.map((point) => periodAxisLabel(point.period, productionFormat));
        assert.equal(new Set(labels).size, labels.length, `${name} ${mode} ${id}`);
      }
      const axis = periodAxis(series, statementMetrics.income);
      const rows = axis.map((point) => `${periodLabel(point.period)}|${point.period.end.slice(0, 10)}`);
      assert.equal(new Set(rows).size, rows.length, `${name} ${mode} rows`);
    }
  }
});

test("every metric in a mode shares the period axis", async () => {
  for (const name of fixtures) {
    const fixture = await load(name);
    for (const mode of ["annual", "quarterly", "ttm"] as const) {
      const series = seriesFor(fixture, mode);
      const axis = series.revenue;
      if (!axis.length) continue;
      for (const [id, points] of Object.entries(series)) {
        assert.equal(points.length, axis.length, `${name} ${mode} ${id} length`);
        assert.deepEqual(points.map((point) => point.period.end), axis.map((point) => point.period.end), `${name} ${mode} ${id} ends`);
      }
    }
  }
});

test("partial balance data supplies its own axis and missing-only modes stay hidden", () => {
  const period = { kind: "instant" as const, start: null, end: "2025-12-31", fiscalYearEnd: null, quarter: null };
  const missing: SeriesPoint = { period, value: null, status: "missing", unit: "USD" };
  const balance: SeriesPoint = { ...missing, value: 0, status: "reported" };
  assert.deepEqual(periodAxis({ revenue: [missing], assets: [balance] }, [...statementMetrics.income, ...statementMetrics.balance]), [balance]);
  const partial = { ...data, annual: { revenue: [0], assets: [1] }, quarterly: { revenue: [0] }, nodes: [
    { ...data.nodes[0], ...missing }, { ...data.nodes[0], ...balance },
  ] };
  assert.equal(hasMode(partial, "annual"), true);
  assert.equal(hasMode(partial, "quarterly"), false);
});

test("true zero is reported while missing and noncomparable are not", () => {
  const period = { kind: "annual" as const, start: "2025-01-01", end: "2025-12-31", fiscalYearEnd: null, quarter: null };
  const point = (value: number | null, status: SeriesPoint["status"]): SeriesPoint => ({ period, value, status, unit: "USD" });
  assert.equal(isReported(point(0, "reported")), true);
  assert.equal(isReported(point(null, "missing")), false);
  assert.equal(isReported(point(5, "noncomparable")), false);
  assert.equal(isReported(null), false);
  const zero = point(0, "reported");
  assert.deepEqual(periodAxis({ grossProfit: [zero] }, statementMetrics.income), [zero]);
});

test("every displayed metric has a catalog label", () => {
  for (const id of Object.values(statementMetrics).flat()) {
    assert.ok(Object.hasOwn(en, `financials.metric.${id}`), id);
  }
});
