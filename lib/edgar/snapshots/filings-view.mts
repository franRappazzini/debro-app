export type FilingFamily = "annual" | "quarterly" | "current" | "proxy";

/** Classify only the forms the read contract exposes; everything else stays unknown. */
export function filingFamily(form: string): FilingFamily | null {
  if (/^10-K(?:\/A)?$/.test(form)) return "annual";
  if (/^10-Q(?:\/A)?$/.test(form)) return "quarterly";
  if (/^8-K(?:\/A)?$/.test(form)) return "current";
  if (/^DEF 14A(?:\/A)?$/.test(form)) return "proxy";
  return null;
}

/** Amendments use the SEC `/A` suffix; they are not folded into the original filing. */
export function isFilingAmendment(form: string): boolean {
  return /\/A$/.test(form);
}

export function filingFormKey(form: string): "filings.form.10K" | "filings.form.10Q" | "filings.form.8K" | "filings.form.proxy" | null {
  const family = filingFamily(form);
  return family === "annual" ? "filings.form.10K"
    : family === "quarterly" ? "filings.form.10Q"
    : family === "current" ? "filings.form.8K"
    : family === "proxy" ? "filings.form.proxy"
    : null;
}

/** Server order is newest-first; filtering and paging never reorder it. */
export function filterFilings<T extends { form: string }>(rows: readonly T[], filter: FilingFamily | "all"): T[] {
  return filter === "all" ? rows.slice(0) : rows.filter((row) => filingFamily(row.form) === filter);
}

export function pageFilings<T>(rows: readonly T[], limit: number): T[] {
  if (!Number.isInteger(limit) || limit < 1) throw Error("Invalid filing limit");
  return rows.slice(0, limit);
}
