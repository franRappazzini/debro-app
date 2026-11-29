import type { HTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";

export type SurfaceVariant = "primary" | "secondary";
export type SurfacePadding = "none" | "sm" | "md" | "lg";
export type SurfaceElement = "div" | "section" | "article" | "aside";

export interface SurfaceProps extends HTMLAttributes<HTMLDivElement> {
  variant?: SurfaceVariant;
  padding?: SurfacePadding;
  bordered?: boolean;
  as?: SurfaceElement;
  children?: ReactNode;
}

export default function Surface({
  variant = "primary",
  padding = "lg",
  bordered = false,
  as: Tag = "div",
  className,
  children,
  ...rest
}: SurfaceProps) {
  return (
    <Tag
      {...rest}
      className={cx("ds-panel", className)}
      data-variant={variant}
      data-padding={padding}
      data-bordered={bordered ? "true" : undefined}
    >
      {children}
    </Tag>
  );
}
