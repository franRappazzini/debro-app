import { test } from "node:test";
import assert from "node:assert/strict";
import { filingFamily, filingFormKey, isFilingAmendment } from "../../lib/edgar/snapshots/filings-view.mts";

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
