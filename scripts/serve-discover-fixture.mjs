// Isolated offline-fixture server used only by Discover evidence capture.
// It serves the built application with a synthetic Privy session and Devnet
// fixtures. Application code never imports this file and has no test bypass.
// Usage: node scripts/serve-discover-fixture.mjs
import { generateKeyPairSync, sign } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { writeFileSync, unlinkSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const appId = "coffline00000000000000000";
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const publicJwk = { ...keys.publicKey.export({ format: "jwk" }), kid: "offline", alg: "ES256", use: "sig" };
const env = {
  ...process.env,
  NEXT_PUBLIC_PRIVY_APP_ID: appId,
  NEXT_PUBLIC_PRIVY_CLIENT_ID: "",
  PRIVY_APP_SECRET: "synthetic-not-a-secret",
  XSTOCKS_ENVIRONMENT: "stage",
  DEBRO_OFFLINE_PUBLIC_JWK: JSON.stringify(publicJwk),
  NEXT_TELEMETRY_DISABLED: "1",
};
const next = fileURLToPath(new URL("../node_modules/next/dist/bin/next", import.meta.url));
const preload = fileURLToPath(new URL("./auth-fixtures/offline-jwks.mjs", import.meta.url));

const port = 3199;
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--import", preload, next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  env,
  stdio: ["ignore", "pipe", "pipe"],
});
// Deliberately do not print server logs, cookies or synthetic tokens.
server.stdout.resume();
server.stderr.resume();

const now = Math.floor(Date.now() / 1000);
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const input = `${encode({ alg: "ES256", typ: "JWT", kid: "offline" })}.${encode({
  aud: appId,
  iss: "privy.io",
  sub: "did:privy:offline-a",
  sid: "offline-a",
  iat: now,
  exp: now + 300,
})}`;
const token = `${input}.${sign("sha256", Buffer.from(input), { key: keys.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;

const cookiePath = "/tmp/debro-xstocks-browser-cookie.txt";
function cleanup() {
  try { unlinkSync(cookiePath); } catch { /* already removed */ }
  if (server.exitCode === null) server.kill("SIGTERM");
}
process.on("SIGTERM", () => { cleanup(); process.exit(0); });
process.on("SIGINT", () => { cleanup(); process.exit(0); });
server.on("exit", (code) => { try { unlinkSync(cookiePath); } catch { /* already removed */ } process.exit(code ?? 0); });

let ready = false;
for (let attempt = 0; attempt < 100; attempt++) {
  if (server.exitCode !== null) throw new Error("Offline fixture server exited before becoming ready (port may be in use)");
  try {
    ready = (await fetch(`${origin}/api/auth/session`)).status === 401;
  } catch { /* starting */ }
  if (ready) break;
  await pause(200);
}
if (!ready) {
  cleanup();
  throw new Error("Offline fixture server did not become ready");
}
writeFileSync(cookiePath, `privy-token=${token}; Path=/; SameSite=Lax`, { mode: 0o600 });
console.log(`Synthetic browser server ready at ${origin}; cookie file: ${cookiePath}. Stop this process after inspection.`);
await new Promise(() => {});
