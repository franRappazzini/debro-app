export interface ButtonStateInput {
  disabled?: boolean;
  loading?: boolean;
}

export interface ButtonState {
  disabled: boolean;
  loading: boolean;
  ariaBusy: "true" | undefined;
}

/** Loading always disables the control to prevent duplicate actions. */
export function resolveButtonState({ disabled, loading }: ButtonStateInput): ButtonState {
  const isLoading = loading === true;
  return {
    disabled: disabled === true || isLoading,
    loading: isLoading,
    ariaBusy: isLoading ? "true" : undefined,
  };
}
