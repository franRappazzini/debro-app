import { type NextRequest } from "next/server";
import { privateHeaders } from "@/lib/portfolio/api.mts";
import { createCanaryOperationLimit } from "@/lib/transactions/canary-operation-limit.mts";
import { CanaryReviewFailure } from "@/lib/transactions/canary-review-diagnostics.mts";
import {
  isSigningTraceId, parseSigningDiagnostic, type SigningDiagnosticReason, type SigningDiagnosticStage, type SigningDiagnostic,
} from "@/lib/transactions/signing-diagnostics.mts";
import { allowsDevelopmentOperation } from "@/lib/transactions/development-wallet-handover.mts";
import { developmentTradingMode, getMainnetTradingRuntime } from "@/lib/transactions/mainnet-trading-runtime";
import { JupiterManagedTradingFailure } from "@/lib/transactions/jupiter-managed-trading.mts";

import { investmentAsset } from "@/lib/transactions/mainnet-canary.mts";

const allow = createCanaryOperationLimit();

function logSigningDiagnostic(traceId: string, stage: SigningDiagnosticStage, reason?: SigningDiagnosticReason,
  detail?: Pick<SigningDiagnostic, "responseKind" | "byteLength" | "comparison">) {
  console.info(JSON.stringify({ event: "investment_signing_diagnostic", traceId, stage, reason, ...detail }));
}

function signingFailureReason(error: unknown): SigningDiagnosticReason {
  if (error instanceof JupiterManagedTradingFailure && error.reason) return error.reason;
  const message = error instanceof Error ? error.message : "";
  if (["expired-canary-order", "expired-or-changed-canary-packet", "canary-review-or-funds-expired"].includes(message)) return "expired";
  if (message === "invalid-wallet-response") return "invalid-response";
  if (message === "invalid-transaction-signature" || message === "invalid-wallet-signature") return "invalid-signature";
  if (message === "changed-transaction-message") return "modified-message-bytes";
  if (message === "changed-signature-slot") return "modified-signature-slot";
  if (message === "unapproved-transaction-message") return "unapproved-message";
  return "server-rejected";
}

export async function POST(request: NextRequest) {
  const json = (body: unknown, status: number) => Response.json(body, { status, headers: privateHeaders });
  const development = process.env.VERCEL_GIT_COMMIT_REF === "development";
  let runtime = development ? null : await getMainnetTradingRuntime("intake");
  if (!development && !runtime) return json({ error: "unavailable" }, 404);
  if (request.headers.get("sec-fetch-site") !== "same-origin" ||
      request.headers.get("content-type") !== "application/json") return json({ error: "invalid_request" }, 400);
  const token = request.cookies.get("privy-token")?.value;
  if (!token) return json({ error: "unauthorized" }, 401);
  const length = Number(request.headers.get("content-length"));
  if (!Number.isSafeInteger(length) || length <= 0 || length > 3000) return json({ error: "invalid_request" }, 400);
  let body;
  try { body = await request.json(); } catch { return json({ error: "invalid_request" }, 400); }
  const { action, wallet, assetId, operationId, commitment, signedTransaction, traceId } = body ?? {};
  if (typeof wallet !== "string" || (action !== "current" &&
      (typeof operationId !== "string" || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/u.test(operationId)))) {
    return json({ error: "invalid_request" }, 400);
  }
  if (development) {
    const mode = developmentTradingMode();
    if (!mode || !allowsDevelopmentOperation(mode, action)) return json({ error: "unavailable" }, 404);
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== new URL(request.url).origin) return json({ error: "invalid_request" }, 400);
    const capability = action === "current" || action === "status" ? "recovery" : "intake";
    try {
      runtime = await getMainnetTradingRuntime(capability);
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  }
  if (!runtime) return json({ error: "unavailable" }, 404);
  const identity = await runtime.reader.authorize(token, wallet).catch(() => null);
  if (!identity) return json({ error: "unauthorized" }, 401);
  if (!allow(identity.userId, action)) return json({ error: "rate_limited" }, 429);
  const requestTraceId = isSigningTraceId(traceId) ? traceId : null;
  const externalOrLegacyManaged = development ? identity.walletKind === "external" :
    typeof commitment === "string" && /^[a-f\d]{64}$/u.test(commitment);
  if (development && (action === "approve" || action === "sign" || action === "submit") &&
      (identity.walletKind === null || (action === "approve" && externalOrLegacyManaged))) {
    return json({ error: "unavailable" }, 404);
  }
  if (externalOrLegacyManaged && (action === "sign" || action === "submit") &&
      (typeof commitment !== "string" || !/^[a-f\d]{64}$/u.test(commitment))) {
    return json({ error: "invalid_request" }, 400);
  }
  try {
    if (action === "signing-diagnostic") {
      const diagnostic = parseSigningDiagnostic(body);
      if (!diagnostic) return json({ error: "invalid_request" }, 400);
      try {
        const managed = await runtime.managedTrading.status(token, wallet, operationId, identity);
        if (!managed) await runtime.storage.operation({ userId: identity.userId, wallet }, operationId);
      } catch {
        return json({ error: "unavailable" }, 404);
      }
      const { traceId, stage, reason, ...detail } = diagnostic;
      logSigningDiagnostic(traceId, stage, reason, detail);
      return json({ recorded: true }, 200);
    }
    if (action === "approve" && typeof commitment === "string" && /^[a-f\d]{64}$/u.test(commitment)) {
      return json(await runtime.investment.approve(token, wallet, operationId, commitment, identity), 200);
    }
    if (action === "sign") {
      if (requestTraceId) logSigningDiagnostic(requestTraceId, "packet-preparation-requested");
      const packet = externalOrLegacyManaged && typeof commitment === "string"
        ? await runtime.managedTrading.startSigning(token, wallet, operationId, commitment, identity)
        : await runtime.investment.startSigning(token, wallet, operationId, identity);
      if (requestTraceId) logSigningDiagnostic(requestTraceId, "packet-preparation-accepted");
      const deadline = runtime.approvalExpiresAt;
      if (deadline !== undefined && Date.now() >= deadline) return json({ error: "unavailable" }, 404);
      return json(deadline === undefined ? packet : { ...packet, expiresAt: Math.min(packet.expiresAt, deadline) }, 200);
    }
    if (action === "submit" && typeof signedTransaction === "string") {
      if (requestTraceId) logSigningDiagnostic(requestTraceId, "submission-requested");
      const result = externalOrLegacyManaged && typeof commitment === "string"
        ? await runtime.managedTrading.submit(token, wallet, operationId, commitment, signedTransaction, identity)
        : await runtime.investment.submit(token, wallet, operationId, signedTransaction, identity);
      if (requestTraceId) logSigningDiagnostic(requestTraceId, "submission-accepted");
      return json(result, 200);
    }
    if (action === "current") {
      if (typeof assetId !== "string" || !investmentAsset(assetId)) return json({ error: "invalid_request" }, 400);
      const managed = await runtime.managedTrading.current(token, wallet, assetId, identity);
      if (managed.operationId) return json(managed, 200);
      const id = await runtime.storage.unresolved({ userId: identity.userId, wallet }, assetId);
      return json(id ? { operationId: id, ...await runtime.investment.reconcile(token, wallet, id, identity) } : { operationId: null }, 200);
    }
    if (action === "decline") return json(await runtime.investment.cancelInvestment(token, wallet, operationId, identity), 200);
    if (action === "dismiss") return json(await runtime.managedTrading.dismiss(token, wallet, operationId, identity), 200);
    if (action === "status") {
      const managed = await runtime.managedTrading.status(token, wallet, operationId, identity);
      return json(managed ?? await runtime.investment.reconcile(token, wallet, operationId, identity), 200);
    }
    return json({ error: "invalid_request" }, 400);
  } catch (error) {
    if (requestTraceId && action === "sign") {
      logSigningDiagnostic(requestTraceId, "packet-preparation-failed", signingFailureReason(error));
    } else if (requestTraceId && action === "submit") {
      logSigningDiagnostic(requestTraceId, "submission-failed", signingFailureReason(error));
    }
    // Policy rejections keep their own exact observed and allowed values.
    return error instanceof JupiterManagedTradingFailure
      ? json({ error: error.status === 429 ? "rate_limited" : "order_unavailable", message: error.message,
        ...(error.reason ? { reason: error.reason } : {}) }, error.status)
      : error instanceof CanaryReviewFailure
      ? json({ error: "order_unavailable", diagnostic: error.diagnostic }, 422)
      : json({ error: "order_unavailable" }, 422);
  }
}
