import type { ButtonHTMLAttributes } from "react";
import { cx } from "./cx";
import Icon, { type IconName } from "./Icon";

export type IconButtonSize = "sm" | "md" | "lg";
export type IconButtonVariant = "ghost" | "neutral";

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children"> {
  /** Required accessible name; icon-only controls have no visible text. */
  label: string;
  icon: IconName;
  size?: IconButtonSize;
  variant?: IconButtonVariant;
}

export default function IconButton({
  label,
  icon,
  size = "md",
  variant = "ghost",
  className,
  type = "button",
  ...rest
}: IconButtonProps) {
  return (
    <button
      {...rest}
      type={type}
      aria-label={label}
      className={cx("ds-icon-button", `ds-icon-button--${size}`, `ds-icon-button--${variant}`, className)}
    >
      <Icon name={icon} />
    </button>
  );
}
