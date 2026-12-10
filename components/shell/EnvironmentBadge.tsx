"use client";

import { useEffect, useId, useRef, useState } from "react";

export interface EnvironmentBadgeProps {
  /** Short always-visible environment label, for example `Mainnet · Beta`. */
  label: string;
  /** Plain explanation shown on click, tap or keyboard activation. */
  description: string;
}

/**
 * Compact environment indicator with a native-button popover.
 *
 * The badge stays in the header at every breakpoint. The explanation is a
 * non-modal popover: it closes on Escape (returning focus to the trigger) or a
 * pointer press outside, so it never traps keyboard users or page content.
 */
export default function EnvironmentBadge({ label, description }: EnvironmentBadgeProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div ref={root} className="shell-environment">
      <button
        ref={trigger}
        type="button"
        className="shell-environment__badge"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="shell-environment__dot" aria-hidden="true" />
        {label}
      </button>
      <div id={id} className="shell-environment__popover" role="note" aria-live="polite" hidden={!open}>
        {description}
      </div>
    </div>
  );
}
