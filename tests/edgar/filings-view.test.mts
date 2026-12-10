import { test } from "node:test";
import assert from "node:assert/strict";
import { filingFamily, filingFormKey, filterFilings, isFilingAmendment, pageFilings } from "../../lib/edgar/snapshots/filings-view.mts";

test("filing families, amendments and unknown forms are classified explicitly", () => {
  assert.equal(filingFamily("10-K"), "annual");
  assert.equal(filingFamily("10-Q"), "quarterly");
  assert.equal(filingFamily("8-K"), "current");
  assert.equal(filingFamily("DEF 14A"), "proxy");
  assert.equal(filingFamily("10-K/A"), "annual");
  assert.equal(isFilingAmendment("10-K/A"), true);
  assert.equal(isFilingAmendment("10-K"), false);
  assert.equal(filingFamily("S-1"), null);
  assert.equal(filingFormKey("S-1"), null);
  assert.equal(filingFormKey("10-K/A"), "filings.form.10K");
  assert.equal(filingFormKey("DEF 14A"), "filings.form.proxy");
});

test("filings filter by family and page without reordering", () => {
  const rows = [{ form: "10-K", accession: "a" }, { form: "8-K", accession: "b" }, { form: "10-K/A", accession: "c" }, { form: "DEF 14A", accession: "d" }];
  assert.deepEqual(filterFilings(rows, "annual").map((row) => row.accession), ["a", "c"]);
  assert.deepEqual(filterFilings(rows, "all").map((row) => row.accession), ["a", "b", "c", "d"]);
  assert.deepEqual(pageFilings(rows, 2).map((row) => row.accession), ["a", "b"]);
  assert.deepEqual(pageFilings(rows, 0).map((row) => row.accession), ["a"]);
  assert.deepEqual(pageFilings(rows, 1.5).map((row) => row.accession), ["a"]);
  assert.deepEqual(pageFilings(rows, Number.NaN).map((row) => row.accession), ["a"]);
});
