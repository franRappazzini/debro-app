import { nativeMutation, requestToken } from "@/lib/auth/mobile.mts";
import { sessionCacheScope } from "@/lib/auth/identity.mts";
import { createRequestLimit, privateHeaders } from "@/lib/portfolio/api.mts";
import { getCanaryRuntime } from "@/lib/transactions/canary-runtime";
import { investmentAsset } from "@/lib/transactions/mainnet-canary.mts";
import { nativeUsdcToRawAtoms, investmentUiToRawAtoms } from "@/lib/xstocks/mint-amounts.mts";

const allow = createRequestLimit();
export async function POST(request: Request) {
  const json = (data: unknown, status: number) => Response.json(data, { status, headers: privateHeaders });
  const token = requestToken(request);
  const size = Number(request.headers.get("content-length"));
  if (!token || !nativeMutation(request) || !Number.isSafeInteger(size) || size <= 0 || size > 1024)
    return json({ error: "invalid_request" }, 400);
  const { wallet, assetId, direction, amount, key } = await request.json().catch(() => null) ?? {};
  const asset = investmentAsset(assetId);
  if (!asset || typeof wallet !== "string" || !["buy","sell"].includes(direction) ||
      typeof amount !== "string" || !/^\d{1,20}(\.\d{1,8})?$/u.test(amount) ||
      typeof key !== "string" || !/^[a-f0-9]{32}$/u.test(key)) return json({ error: "invalid_request" }, 400);
  const runtime = await getCanaryRuntime();
  if (!runtime) return json({error:"unavailable"},503);
  const identity = await runtime.reader.authorize(token, wallet).catch(() => null);
  if (!identity || request.headers.get("x-debro-session-scope") !== sessionCacheScope(identity))
    return json({error:"unauthorized"},401);
  if (!allow(identity.userId)) return json({error:"rate_limited"},429);
  try {
    const balance = await runtime.reader.balance(token, wallet, asset, request.signal, identity);
    const at = Date.now();
    if (at >= balance.expiresAt || at >= identity.expiresAt * 1000) throw Error();
    const input = direction === "buy" ? nativeUsdcToRawAtoms(amount, balance.usdc.mint, at)
      : investmentUiToRawAtoms(amount, balance.xstock.mint, at);
    const review = await runtime.managedTrading.prepareReview(token, wallet, asset, direction, input, key,
      request.signal, {mode:"custom", bps:50}, identity);
    return json({ ...review, wallet, assetId, mint:asset.mint, direction, walletKind:identity.walletKind, key, amount },200);
  } catch { return json({error:"review_unavailable"},422); }
}
