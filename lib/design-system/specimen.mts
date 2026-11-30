export interface SpecimenEnvironment {
  NODE_ENV?: string | undefined;
}

/**
 * The interactive design-system specimen is a local development harness only.
 * A production build or `next start` must never expose it.
 */
export function specimenAvailable(env: SpecimenEnvironment = process.env): boolean {
  return env.NODE_ENV === "development";
}
