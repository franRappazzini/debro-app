"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export interface CompactControlProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  selected?: boolean;
  children: ReactNode;
}

export default function CompactControl({
  selected = false,
  className,
  children,
  type = "button",
  ...rest
}: CompactControlProps) {
  return (
    <button {...rest} type={type} aria-pressed={selected} className={cx("ds-chip", className)}>
      {children}
    </button>
  );
}

export interface CompactControlGroupProps {
  label: string;
  children: ReactNode;
  className?: string;
}

export function CompactControlGroup({ label, children, className }: CompactControlGroupProps) {
  return (
    <div className={cx("ds-chip-group", className)} role="group" aria-label={label}>
      {children}
    </div>
  );
}
