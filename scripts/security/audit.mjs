import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// npm's complete audit remains the source of findings. Only this reviewed graph
// may use the temporary exception; changed versions/paths/causes require review.
// Explicitly authorized CI contexts are limited to development and dev3.
export const AUTHORIZED_EXCEPTION_CONTEXTS = Object.freeze(["development", "dev3"]);

function resolveContext({ development = false, context } = {}) {
  if (context !== undefined) {
    if (typeof context !== "string" || context.length === 0) {
      throw new Error("Invalid audit context");
    }
    return context;
  }
  return development ? "development" : "strict";
}

export function checkAudit(report, lock, policy, options = {}) {
  const { now = Date.now() } = options;
  const context = resolveContext(options);
  if (report.auditReportVersion !== 2 || report.error ||
      !report.vulnerabilities || !report.metadata?.vulnerabilities) {
    throw new Error("Invalid or unavailable npm audit report");
  }
  const rejected = [];
  const accepted = [];
  const active = AUTHORIZED_EXCEPTION_CONTEXTS.includes(context) &&
    Number.isFinite(Date.parse(policy.expiresAt)) &&
    now < Date.parse(policy.expiresAt);
  for (const [name, finding] of Object.entries(report.vulnerabilities)) {
    if (!["info", "low", "moderate", "high", "critical"].includes(finding.severity)) {
      throw new Error("Unknown audit severity");
    }
    if (!["high", "critical"].includes(finding.severity)) continue;
    const approved = policy.findings[name];
    const matches = active && approved && finding.severity === "high" &&
      approved.severity === finding.severity &&
      Array.isArray(finding.via) && finding.via.length > 0 &&
      JSON.stringify(finding.via) === JSON.stringify(approved.via) &&
      Array.isArray(finding.nodes) && finding.nodes.length > 0 &&
      finding.nodes.every((node) => approved.nodes[node] &&
        lock.packages[node]?.version === approved.nodes[node]);
    (matches ? accepted : rejected).push(name);
  }
  // A truncated/inconsistent report must never turn into an audit pass.
  const counts = report.metadata.vulnerabilities;
  if (counts.high + counts.critical !== accepted.length + rejected.length) {
    throw new Error("Inconsistent npm audit counts");
  }
  return { accepted, rejected, context, active };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const context = process.env.DEBRO_AUDIT_CONTEXT ?? "strict";
    const result = spawnSync("npm", ["audit", "--json"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    if (result.error || ![0, 1].includes(result.status)) throw new Error("npm audit could not complete");
    const report = JSON.parse(result.stdout);
    const lock = JSON.parse(readFileSync(new URL("../../package-lock.json", import.meta.url)));
    const policy = JSON.parse(readFileSync(new URL("../../docs/security/privy-zod-exception.json", import.meta.url)));
    const { accepted, rejected, active } = checkAudit(report, lock, policy, { context });
    console.log("npm audit totals:", report.metadata.vulnerabilities);
    console.log(`Temporary dependency exception (${context}): ${active ? accepted.length : 0} accepted findings; expires ${policy.expiresAt}`);
    if (rejected.length) throw new Error(`Unapproved high/critical findings: ${rejected.join(", ")}`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
