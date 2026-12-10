import { NextRequest, NextResponse, connection } from "next/server";
import { authenticationConfigured, verifyIdentity } from "@/lib/auth/server";
import { getCatalog } from "@/lib/xstocks/server";
export async function GET(request: NextRequest) {
  await connection();
  const headers = { "Cache-Control": "private, no-store, max-age=0", Vary: "Cookie, Authorization" };
  if (!authenticationConfigured()) return NextResponse.json({ error: "authentication_unavailable" }, { status: 503, headers });
  const authorization = request.headers.get("authorization");
  const token = authorization !== null ? /^Bearer ([^\s]+)$/u.exec(authorization)?.[1] : request.cookies.get("privy-token")?.value;
  if (!await verifyIdentity(token)) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });
  try {
    const catalog = await getCatalog();
    return NextResponse.json(catalog, { headers });
  } catch {
    return NextResponse.json({ error: "catalog_unavailable" }, { status: 503, headers });
  }
}
