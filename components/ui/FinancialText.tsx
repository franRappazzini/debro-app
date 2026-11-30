import type { ReactNode } from "react";
import { cx } from "./cx";

export type FinancialTone = "neutral" | "positive" | "negative";
export type FinancialVariant = "body" | "headline" | "secondary" | "auxiliary";

export interface FinancialTextProps {
  children: ReactNode;
  tone?: FinancialTone;
  variant?: FinancialVariant;
  className?: string;
  /**
   * Localized meaning rendered as visually hidden text, so positive/negative
   * states remain understandable without relying on color alone.
   */
  trendLabel?: string;
}

export default function FinancialText({
  children,
  tone = "neutral",
  variant = "body",
  className,
  trendLabel,
}: FinancialTextProps) {
  const glyph = tone === "positive" ? "▲" : tone === "negative" ? "▼" : null;
  return (
    <span className={cx("ds-financial", className)} data-tone={tone} data-variant={variant}>
      {trendLabel && <span className="ds-visually-hidden">{trendLabel}: </span>}
      {glyph && (
        <span className="ds-financial__trend" aria-hidden="true">
          {glyph}
        </span>
      )}
      {children}
    </span>
  );
}
