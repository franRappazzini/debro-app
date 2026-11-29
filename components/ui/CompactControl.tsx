"use client";

import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import Icon from "./Icon";

export type CompactControlGroupLayout = "compact" | "fullWidth";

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
      <span className="ds-chip__indicator" aria-hidden="true">
        {selected && <Icon name="check" size={12} />}
      </span>
      {children}
    </button>
  );
}

export interface CompactControlGroupProps {
  label: string;
  children: ReactNode;
  className?: string;
  layout?: CompactControlGroupLayout;
}

export function CompactControlGroup({ label, children, className, layout = "compact" }: CompactControlGroupProps) {
  return (
    <div className={cx("ds-chip-group", className)} role="group" aria-label={label} data-layout={layout}>
      {children}
    </div>
  );
}
