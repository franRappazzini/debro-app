import { NextRequest, NextResponse } from "next/server";
import { verifyFaucetRecipient } from "@/lib/debro-direct/faucet/access.mts";
import { explicitDevnetTradingActivation } from "@/lib/debro-direct/trading-activation.mts";
import { InsufficientSolError, prepareTrade, tradeRpcCode } from "@/lib/debro-direct/trading-chain.mts";
import { parseIntent } from "@/lib/debro-direct/trading-intent.mts";
import { publicTrade } from "@/lib/debro-direct/trading-ledger.mts";
import { grantSigning, prepareSetupFollowUp, readTradeStatus, submitSignedTrade, tradeLedger } from "@/lib/debro-direct/trading-server.mts";
import { integrationErrorCode } from "@/lib/debro-direct/read.mts";

const knownErrors = new Set([
  "amount-limit", "daily-limit", "insufficient-sol", "invalid-price", "invalid-signature", "review-unavailable",
  "not-order-owner", "self-fill", "setup-complete", "setup-required", "simulation-failed",
  "stale-order", "trade-in-progress", "trading-disabled",
  "blockhash-expired", "blockhash-unavailable", "simulation-effects-mismatch", "simulation-instruction-error",
  "compute-budget-exceeded", "stale-rpc-state", "missing-maker-state", "missing-token-account", "setup-verification-pending",
  "rpc-timeout", "rpc-rate-limited", "rpc-transport",
]);
const validId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function json(data: object, status = 200) {
  return NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: NextRequest) {
  let payload: Record<string, unknown>;
  try {
    const body = await request.text();
    if (body.length > 4096) return json({ error: "invalid-request" }, 400);
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "invalid-request" }, 400);
    payload = parsed as Record<string, unknown>;
  } catch {
    return json({ error: "invalid-request" }, 400);
  }

  try {
    const token = /^Bearer ([^\s]+)$/u.exec(request.headers.get("authorization") ?? "")?.[1];
    const access = await verifyFaucetRecipient(token, payload.wallet);
    if (!access.ok || !access.userId || !access.wallet) {
      return json({ error: access.reason }, access.reason === "unauthenticated" ? 401 : 403);
    }
    const owner = { userId: access.userId, wallet: access.wallet };
    const active = explicitDevnetTradingActivation(process.env);
    const id = typeof payload.id === "string" && validId.test(payload.id) ? payload.id : null;
    if (payload.id !== undefined && payload.id !== null && !id) return json({ error: "invalid-request" }, 400);

    if (payload.action === "prepare") {
      if (id) {
        if (payload.intent !== undefined) return json({ error: "invalid-request" }, 400);
        const ledger = tradeLedger();
        if (!active || !ledger) return json({ error: "trading-disabled" }, 503);
        return json({ active, result: await prepareSetupFollowUp(ledger, owner, id) });
      }
      const intent = parseIntent(payload.intent);
      if (!intent) return json({ error: "invalid-intent" }, 400);
      const preparation = await prepareTrade(owner.wallet, intent);
      if (!active) return json({ active: false, preview: preparation.review, result: null });
      const ledger = tradeLedger();
      if (!ledger) return json({ error: "trading-disabled" }, 503);
      return json({ active, result: publicTrade(await ledger.reserveReview(owner, preparation)) });
    }

    if (!active && (payload.action === "authorize" || payload.action === "submit")) {
      return json({ error: "trading-disabled" }, 503);
    }
    const ledger = tradeLedger();
    if (payload.action === "status") {
      return json({ active, result: ledger ? await readTradeStatus(ledger, owner, id) : null });
    }
    if (payload.action === "history") {
      return json({ active, history: ledger ? await ledger.history(owner) : [] });
    }
    if (!id || !ledger) return json({ error: "invalid-request" }, 400);
    if (payload.action === "discard") {
      const result = await ledger.discard(owner, id);
      return json({ active, result: result ? publicTrade(result) : await readTradeStatus(ledger, owner, id) });
    }
    if (payload.action === "authorize") return json({ active, ...await grantSigning(ledger, owner, id) });
    if (payload.action === "submit" && typeof payload.signed === "string" && payload.signed.length <= 1644) {
      return json({ active, result: await submitSignedTrade(ledger, owner, id, payload.signed) });
    }
    return json({ error: "invalid-request" }, 400);
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const code = tradeRpcCode(error) ?? integrationErrorCode(error);
    if (error instanceof InsufficientSolError) {
      return json({ error: "insufficient-sol", requiredSol: String(error.required), availableSol: String(error.available) }, 409);
    }
    return json({ error: knownErrors.has(message) ? message : code ?? "trade-unavailable" }, 409);
  }
}
