import { pathToFileURL } from "node:url";

/**
 * Resolve the dependency-audit context for CI.
 * Only explicitly authorized contexts may use the reviewed Privy/Zod exception:
 * - pull_request targeting development, excluding dev3-related heads
 * - push to development
 * - pull_request targeting dev3
 * - push to dev3
 * Everything else, including workflow_dispatch and staging/main, is strict.
 */
export function resolveAuditContext({
  eventName = "",
  baseRef = "",
  headRef = "",
  ref = "",
} = {}) {
  if (eventName === "pull_request") {
    if (baseRef === "development" && !headRef.toLowerCase().includes("dev3")) {
      return "development";
    }
    if (baseRef === "dev3") {
      return "dev3";
    }
    return "strict";
  }

  if (eventName === "push") {
    if (ref === "refs/heads/development") return "development";
    if (ref === "refs/heads/dev3") return "dev3";
    return "strict";
  }

  return "strict";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const context = resolveAuditContext({
    eventName: process.env.GITHUB_EVENT_NAME,
    baseRef: process.env.GITHUB_BASE_REF,
    headRef: process.env.GITHUB_HEAD_REF,
    ref: process.env.GITHUB_REF,
  });
  process.stdout.write(`${context}\n`);
}
