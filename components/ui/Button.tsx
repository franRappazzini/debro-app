import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import Icon, { type IconName } from "./Icon";
import { resolveButtonState } from "./state.mts";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "outline" | "destructive";
export type ButtonSize = "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
  leadingIcon?: IconName;
  trailingIcon?: IconName;
  children: ReactNode;
}

export default function Button({
  variant = "primary",
  size = "md",
  loading = false,
  fullWidth = false,
  leadingIcon,
  trailingIcon,
  className,
  children,
  type = "button",
  disabled,
  ...rest
}: ButtonProps) {
  const state = resolveButtonState({ disabled, loading });
  return (
    <button
      {...rest}
      type={type}
      className={cx("ds-button", `ds-button--${variant}`, `ds-button--${size}`, fullWidth && "ds-button--full", className)}
      disabled={state.disabled}
      aria-busy={state.ariaBusy}
      data-loading={state.loading ? "true" : undefined}
    >
      {state.loading && <span className="ds-button__spinner" aria-hidden="true" />}
      {leadingIcon && <Icon name={leadingIcon} className="ds-button__icon" />}
      <span className="ds-button__label">{children}</span>
      {trailingIcon && <Icon name={trailingIcon} className="ds-button__icon" />}
    </button>
  );
}
