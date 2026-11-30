import type { InputHTMLAttributes, ReactNode } from "react";
import { cx } from "./cx";
import { fieldA11y } from "./a11y.mts";

export type InputVariant = "outlined" | "filled";

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  /** Required so the label and any described-by ids stay deterministic. */
  id: string;
  label: string;
  hint?: string;
  error?: string;
  leading?: ReactNode;
  trailing?: ReactNode;
  containerClassName?: string;
  variant?: InputVariant;
}

export default function Input({
  id,
  label,
  hint,
  error,
  leading,
  trailing,
  containerClassName,
  variant = "outlined",
  className,
  required,
  disabled,
  ...rest
}: InputProps) {
  const a11y = fieldA11y({ id, hint, error });
  return (
    <div className={cx("ds-field", containerClassName)}>
      <label className="ds-field__label" htmlFor={id}>
        {label}
        {required && <span className="ds-field__required" aria-hidden="true"> *</span>}
      </label>
      <div
        className="ds-input"
        data-variant={variant}
        data-invalid={a11y.invalid ? "true" : undefined}
        data-disabled={disabled ? "true" : undefined}
      >
        {leading && <span className="ds-input__affix">{leading}</span>}
        <input
          {...rest}
          id={id}
          className={cx("ds-input__control", className)}
          required={required}
          disabled={disabled}
          aria-invalid={a11y.invalid ? true : undefined}
          aria-describedby={a11y.describedBy}
        />
        {trailing && <span className="ds-input__affix">{trailing}</span>}
      </div>
      {hint && <p id={a11y.hintId} className="ds-field__hint">{hint}</p>}
      {error && <p id={a11y.errorId} className="ds-field__error">{error}</p>}
    </div>
  );
}
