// Isolated offline-fixture server used only by Discover evidence capture.
// It serves the built application with a synthetic Privy session and Devnet
// fixtures. Application code never imports this file and has no test bypass.
// Usage: node scripts/serve-discover-fixture.mjs
import { generateKeyPairSync, sign } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { constants, cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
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
const root = fileURLToPath(new URL("..", import.meta.url));
const signing = process.argv.includes("--signing");
const cwd = signing ? mkdtempSync(join(tmpdir(), "debro-signing-browser-")) : root;
if (signing) {
  process.on("exit", () => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ["app", "components", "lib", "public", "node_modules", "package.json", "package-lock.json", "tsconfig.json",
    "next.config.ts", "proxy.ts", "scripts/auth-fixtures/offline-privy-client.mjs"]) {
    cpSync(join(root, path), join(cwd, path), { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true });
  }
  const browserCheck = readFileSync(join(root, "scripts/check-investment-browser.mjs"), "utf8");
  const fixtureStart = browserCheck.indexOf("function quoteFixture(");
  const fixtureEnd = browserCheck.indexOf("\nmkdirSync(directory", fixtureStart);
  const browserFixture = browserCheck.slice(fixtureStart, fixtureEnd);
  const offlineClient = join(cwd, "scripts/auth-fixtures/offline-privy-client.mjs");
  writeFileSync(offlineClient, readFileSync(offlineClient, "utf8") + `

${browserFixture}
if (typeof window !== "undefined") {
  const setup = sessionStorage.getItem("debro-browser-fixture");
  if (setup) quoteFixture(...JSON.parse(setup));
}
`);
  const config = join(cwd, "next.config.ts");
  writeFileSync(config, readFileSync(config, "utf8").replace("turbopack: {", `turbopack: {
    resolveAlias: {
      "@privy-io/react-auth": "./scripts/auth-fixtures/offline-privy-client.mjs",
      "@privy-io/react-auth/solana": "./scripts/auth-fixtures/offline-privy-client.mjs",
    },`));
  for (const name of Object.keys(env)) {
    if (name.startsWith("DEBRO_CANARY_")) delete env[name];
  }
  Object.assign(env, {
    NEXT_PUBLIC_DEBRO_CANARY: "true",
    NEXT_PUBLIC_PRIVY_CLIENT_ID: "synthetic-browser-client",
    VERCEL: "1", VERCEL_ENV: "preview", VERCEL_TARGET_ENV: "preview", VERCEL_GIT_COMMIT_REF: "gecko-mainnet",
    VERCEL_GIT_PROVIDER: "github", VERCEL_GIT_REPO_OWNER: "franRappazzini", VERCEL_GIT_REPO_SLUG: "debro-app",
    DEBRO_ENVIRONMENT: "gecko-mainnet",
    DEBRO_CANARY_NETWORK: "mainnet", DEBRO_CANARY_READ_ONLY: "true",
    DEBRO_CANARY_OWNER_ID: "did:privy:offline", DEBRO_CANARY_WALLET: "SysvarRent111111111111111111111111111111111",
    DEBRO_CANARY_PRIVY_APP_ID: appId, DEBRO_CANARY_PRIVY_APP_SECRET: "synthetic-canary-secret",
    DEBRO_CANARY_JUPITER_API_KEY: "offline-jupiter", DEBRO_CANARY_COINGECKO_API_KEY: "offline-coingecko",
    DEBRO_CANARY_RPC_URL: "https://rpc.invalid", DEBRO_CANARY_DATABASE_URL: "postgresql://fixture:fixture@127.0.0.1:1/offline?sslmode=require",
  });
  const build = spawnSync(process.execPath, [join(cwd, "node_modules/next/dist/bin/next"), "build"], { cwd, env, stdio: "inherit" });
  if (build.status !== 0) process.exit(1);
}
const next = join(cwd, "node_modules/next/dist/bin/next");
const preload = fileURLToPath(new URL("./auth-fixtures/offline-jwks.mjs", import.meta.url));

const portIndex = process.argv.indexOf("--port");
const port = portIndex === -1 ? 3199 : Number(process.argv[portIndex + 1]);
if (!Number.isSafeInteger(port) || port <= 0 || port > 65_535) throw new Error("Invalid --port");
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, ["--import", preload, next, "start", "--hostname", "127.0.0.1", "--port", String(port)], {
  env,
  cwd,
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
  sub: signing ? env.DEBRO_CANARY_OWNER_ID : "did:privy:offline-a",
  sid: "offline-a",
  iat: now,
  exp: now + (signing ? 3600 : 300),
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
