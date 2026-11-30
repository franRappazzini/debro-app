import type { ReactNode } from "react";
import { cx } from "./cx";

export interface DisclosureProps {
  /** Visible summary label; copy stays in the consumer. */
  label: ReactNode;
  children: ReactNode;
  className?: string;
}

/**
 * Native, accessible disclosure. The marker stays visible and the content is
 * collapsed by default unless the caller opens it.
 */
export default function Disclosure({ label, children, className }: DisclosureProps) {
  return (
    <details className={cx("ds-disclosure", className)}>
      <summary className="ds-disclosure__summary">{label}</summary>
      <div className="ds-disclosure__content">{children}</div>
    </details>
  );
}
