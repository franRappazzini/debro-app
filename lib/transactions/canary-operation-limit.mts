import { createRequestLimit } from "../portfolio/api.mts";

// Separate polling and action windows: status refreshes cannot consume the
// capacity needed to advance or recover an operation.
export function createCanaryOperationLimit(now = Date.now) {
  const polling = createRequestLimit(now, 120);
  const actions = createRequestLimit(now, 120);
  return (userId: string, action: unknown) =>
    (action === "status" || action === "current" ? polling : actions)(userId);
}
