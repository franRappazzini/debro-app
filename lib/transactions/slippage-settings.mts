/**
 * Owner-approved Buy/Sell slippage settings. Automatic slippage stays the
 * default and is never represented by a request parameter. An explicit custom
 * value is an exact integer tolerance in basis points.
 */
export const slippageLimits = Object.freeze({
  minimumBps: 10,
  maximumBps: 500,
  stepBps: 1,
  warningAboveBps: 100,
  presetsBps: Object.freeze([50, 100, 200] as const),
});

export type SlippageSetting = { readonly mode: "auto" } | { readonly mode: "custom"; readonly bps: number };

export const automaticSlippage: SlippageSetting = Object.freeze({ mode: "auto" });

/** Parse a wire value. Absent means Auto; anything malformed is rejected. */
export function readSlippageSetting(value: unknown): SlippageSetting {
  if (value === undefined || value === null) return automaticSlippage;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid-slippage-setting");
  const row = value as Record<string, unknown>;
  if (Object.keys(row).some(key => key !== "mode" && key !== "bps")) throw new Error("invalid-slippage-setting");
  if (row.mode === "auto") {
    if (row.bps !== undefined) throw new Error("invalid-slippage-setting");
    return automaticSlippage;
  }
  if (row.mode !== "custom" || typeof row.bps !== "number" || !Number.isInteger(row.bps) ||
      row.bps < slippageLimits.minimumBps || row.bps > slippageLimits.maximumBps) {
    throw new Error("invalid-slippage-setting");
  }
  return { mode: "custom", bps: row.bps };
}

/** The exact request override. Auto deliberately returns undefined. */
export function slippageRequestBps(setting: SlippageSetting | undefined): number | undefined {
  return setting?.mode === "custom" ? setting.bps : undefined;
}

/** The ceiling used to validate the provider's returned slippage. */
export function slippageCeilingBps(setting: SlippageSetting | undefined, automaticCeiling: number): number {
  return setting?.mode === "custom" ? setting.bps : automaticCeiling;
}

export function slippageWarningVisible(setting: SlippageSetting | undefined): boolean {
  return setting?.mode === "custom" && setting.bps > slippageLimits.warningAboveBps;
}

/** Keep zero neutral: a zero basis-point impact must never render as "-0%". */
export function signedPriceImpactBps(bps: number, favorable: boolean | undefined): number {
  return bps === 0 ? 0 : favorable === true ? bps : -bps;
}

/** The normalized setting persisted and replayed for a review. Absent means Auto. */
export function normalizeSlippageSetting(setting: SlippageSetting | undefined): SlippageSetting {
  return setting?.mode === "custom" ? { mode: "custom", bps: setting.bps } : automaticSlippage;
}

/** Compare a persisted setting with a new request; a missing historical value is Auto. */
export function sameSlippageSetting(left: SlippageSetting | undefined, right: SlippageSetting | undefined): boolean {
  const a = normalizeSlippageSetting(left);
  const b = normalizeSlippageSetting(right);
  return a.mode === b.mode && (a.mode === "auto" || (b.mode === "custom" && a.bps === b.bps));
}
