export interface FieldA11yInput {
  id: string;
  hint?: string;
  error?: string;
}

export interface FieldA11y {
  invalid: boolean;
  describedBy: string | undefined;
  errorId: string | undefined;
  hintId: string | undefined;
}

/** Deterministic label/error/hint wiring for the shared input foundation. */
export function fieldA11y({ id, hint, error }: FieldA11yInput): FieldA11y {
  const errorId = error ? `${id}-error` : undefined;
  const hintId = hint ? `${id}-hint` : undefined;
  const ids = [errorId, hintId].filter((value): value is string => Boolean(value));
  return {
    invalid: Boolean(error),
    describedBy: ids.length > 0 ? ids.join(" ") : undefined,
    errorId,
    hintId,
  };
}
