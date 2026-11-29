import type { CSSProperties } from "react";
import { cx } from "./cx";

export type SkeletonRadius = "small" | "compact" | "pill";

export interface SkeletonProps {
  className?: string;
  width?: CSSProperties["width"];
  height?: CSSProperties["height"];
  radius?: SkeletonRadius;
  /** Optional localized loading label; decorative skeletons stay hidden. */
  label?: string;
}

export default function Skeleton({ className, width, height, radius = "small", label }: SkeletonProps) {
  return (
    <span
      className={cx("ds-skeleton", className)}
      data-radius={radius}
      style={{ width, height }}
      role={label ? "status" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {label && <span className="ds-visually-hidden">{label}</span>}
    </span>
  );
}
