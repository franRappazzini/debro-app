import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { sessionCacheScope } from "@/lib/auth/identity.mts";
import { NextRequest, NextResponse, connection } from "next/server";

export async function GET(request: NextRequest) {
  await connection();
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Authorization" };
  if (!authenticationConfigured()) return NextResponse.json({ error: "authentication_unavailable" }, { status: 503, headers });
  const authorization = request.headers.get("authorization");
  // An invalid explicit bearer must not fall back to another cookie identity.
  const token = authorization !== null
    ? (/^Bearer ([^\s]+)$/u.exec(authorization)?.[1])
    : request.cookies.get("privy-token")?.value;
  const identity = await verifyIdentity(token);
  if (!identity) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });
  return NextResponse.json({ user: { id: identity.userId }, expiresAt: identity.expiresAt },
    { headers: { ...headers, "X-DeBro-Session-Scope": sessionCacheScope(identity) } });
}
