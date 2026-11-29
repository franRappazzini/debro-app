"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cx } from "./cx";
import Icon from "./Icon";
import { isSegmentKey, nextEnabledIndex } from "./segmented.mts";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
  /** Optional presentational hook (for example Buy/Sell tone styling). */
  className?: string;
}

export interface SegmentedControlProps<T extends string> {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Accessible name for the radiogroup. */
  label: string;
  className?: string;
  disabled?: boolean;
}

export default function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  label,
  className,
  disabled = false,
}: SegmentedControlProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const selectedIndex = options.findIndex((option) => option.value === value);
  const firstEnabled = options.findIndex((option) => !option.disabled && !disabled);
  const tabStop = selectedIndex >= 0 && !options[selectedIndex]?.disabled && !disabled ? selectedIndex : firstEnabled;

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!isSegmentKey(event.key)) return;
    event.preventDefault();
    const target = nextEnabledIndex(
      options.length,
      index,
      event.key,
      options.map((option) => option.disabled === true || disabled),
    );
    if (target < 0) return;
    refs.current[target]?.focus();
    const next = options[target];
    if (next.value !== value) onChange(next.value);
  }

  return (
    <div className={cx("ds-segmented", className)} role="radiogroup" aria-label={label}>
      {options.map((option, index) => {
        const checked = option.value === value;
        return (
          <button
            key={option.value}
            ref={(element) => {
              refs.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={disabled || option.disabled}
            tabIndex={index === tabStop ? 0 : -1}
            className={cx("ds-segmented__option", option.className)}
            onClick={() => {
              if (!disabled && !option.disabled && option.value !== value) onChange(option.value);
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
          >
            {checked && (
              <span className="ds-segmented__indicator" aria-hidden="true">
                <Icon name="check" size={14} />
              </span>
            )}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
