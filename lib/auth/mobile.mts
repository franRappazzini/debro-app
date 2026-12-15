// An explicit invalid Authorization header always overrides cookie credentials.
export function requestToken(request: Request, cookie?: string) {
  const raw = request.headers.get("authorization");
  return raw === null ? cookie : /^Bearer ([^\s,]+)$/u.exec(raw)?.[1];
}

// No ambient credentials or browser requests on the native mutation path.
// Callers must verify the token, scope and association before any operation.
export function nativeMutation(request: Request) {
  return request.method === "POST" && !!requestToken(request) &&
    ["cookie", "origin", "sec-fetch-site", "sec-fetch-mode", "referer"].every(h => !request.headers.has(h)) &&
    request.headers.get("content-type")?.split(";")[0].trim() === "application/json" &&
    /^[0-9a-f]{64}$/u.test(request.headers.get("x-debro-session-scope") ?? "");
}
