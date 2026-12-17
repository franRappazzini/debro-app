import { createPublicKey, verify } from "node:crypto";
import { attestDevelopmentMainnet, type AttestationStorage } from "./development-mainnet-attestation.mts";

const path = "/api/internal/development-attestation";
const audience = "debro:development:runtime-attestation:v1";
const replayPolicy = "owner-approved-bounded-repeat";
const maxBodyBytes = 2_048;
const maxAuthorizationMs = 60_000;
const maxProbeMs = 35_000;
const maxBodyMs = 2_000;
const privateHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

type Environment = Readonly<Record<string, string | undefined>>;
const phases = {
  "quota-only": { storage: "quota-only", walletReads: false },
  "wallet-only": { storage: "quota-only", walletReads: true },
  "split-role": { storage: "split-role", walletReads: false },
  "split-role-wallet-only": { storage: "split-role", walletReads: true },
} as const;

type Deployment = { project: string; deployment: string; commit: string; hostname: string };
type Authorization = Deployment & {
  iss: "debro-owner";
  aud: typeof audience;
  method: "POST";
  path: typeof path;
  replay: typeof replayPolicy;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  phase: keyof typeof phases;
  pooledHost: string;
  directHost: string;
  privyApp: string;
  privyClient: string;
  rpcOrigin: string;
  rpcUrlSha256: string;
};

const fields = [
  "iss", "aud", "method", "path", "replay", "nonce", "issuedAt", "expiresAt", "phase", "pooledHost", "directHost",
  "privyApp", "privyClient", "rpcOrigin", "rpcUrlSha256", "project", "deployment", "commit", "hostname",
] as const satisfies readonly (keyof Authorization)[];

export function inactiveAttestation() {
  return new Response(null, { status: 404, headers: privateHeaders });
}

function deploymentIdentity(env: Environment): Deployment | null {
  const { VERCEL_PROJECT_ID: project, VERCEL_DEPLOYMENT_ID: deployment, VERCEL_GIT_COMMIT_SHA: commit,
    VERCEL_URL: hostname } = env;
  if (env.DEBRO_RUNTIME_ATTESTATION_ENABLED !== "true" || env.DEBRO_RUNTIME_ATTESTATION_REPLAY_POLICY !== replayPolicy ||
      env.VERCEL !== "1" || env.VERCEL_ENV !== "preview" || env.VERCEL_TARGET_ENV !== "preview" ||
      env.VERCEL_GIT_PROVIDER !== "github" || env.VERCEL_GIT_REPO_OWNER?.toLowerCase() !== "franrappazzini" ||
      env.VERCEL_GIT_REPO_SLUG !== "debro-app" || env.VERCEL_GIT_COMMIT_REF !== "development" ||
      !project || !/^prj_[a-zA-Z0-9]+$/u.test(project) || !deployment || !/^dpl_[a-zA-Z0-9]+$/u.test(deployment) ||
      !commit || !/^[0-9a-f]{40}$/u.test(commit) || commit !== env.DEBRO_RUNTIME_ATTESTATION_APPROVED_COMMIT ||
      !hostname || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/u.test(hostname)) return null;
  return { project, deployment, commit, hostname };
}

function base64url(value: string, bytes?: number) {
  const decoded = Buffer.from(value, "base64url");
  return decoded.toString("base64url") === value && (bytes === undefined || decoded.length === bytes) ? decoded : null;
}

async function boundedRequestBody(request: Request, signal: AbortSignal) {
  const length = request.headers.get("content-length");
  if (!request.body || signal.aborted || (length !== null && (!/^[1-9][0-9]{0,3}$/u.test(length) ||
      Number(length) > maxBodyBytes))) return null;
  const reader = request.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const bytes = new Uint8Array(maxBodyBytes);
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (signal.aborted) return null;
      if (done) break;
      if (size + value.byteLength > maxBodyBytes) {
        cancel();
        return null;
      }
      bytes.set(value, size);
      size += value.byteLength;
    }
    if (!size || (length !== null && Number(length) !== size)) return null;
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, size));
  } finally {
    signal.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

function signedAuthorization(body: string, key: string, expected: Deployment, now: number): Authorization | null {
  const match = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{86})$/u.exec(body);
  if (!match || match[0] !== body) return null;
  const payload = base64url(match[1]);
  const signature = base64url(match[2], 64);
  // An Ed25519 SPKI has a fixed 44-byte DER encoding.
  const der = base64url(key, 44);
  if (!payload || !signature || !der) return null;
  const publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
  if (publicKey.asymmetricKeyType !== "ed25519" || !verify(null, Buffer.from(`v1.${match[1]}`), publicKey, signature)) return null;

  const json = new TextDecoder("utf-8", { fatal: true }).decode(payload);
  const parsed: Partial<Authorization> | null = JSON.parse(json);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed) || JSON.stringify(parsed) !== json ||
      Object.keys(parsed).length !== fields.length || fields.some(field => !Object.hasOwn(parsed, field))) return null;
  const { issuedAt, expiresAt, pooledHost, directHost, privyApp, privyClient, rpcOrigin, rpcUrlSha256 } = parsed;
  const host = (name: unknown): name is string => typeof name === "string" && name.length <= 255 &&
    /^[a-z0-9.-]+(?::[0-9]{1,5})?$/u.test(name);
  const identifier = (value: unknown): value is string => typeof value === "string" && /^[a-zA-Z0-9_-]{1,128}$/u.test(value);
  const rpc = typeof rpcOrigin === "string" && URL.parse(rpcOrigin);
  if (parsed.iss !== "debro-owner" || parsed.aud !== audience || parsed.method !== "POST" || parsed.path !== path ||
      parsed.replay !== replayPolicy || typeof parsed.nonce !== "string" || !/^[0-9a-f]{32}$/u.test(parsed.nonce) ||
      typeof issuedAt !== "number" || typeof expiresAt !== "number" || !Number.isSafeInteger(issuedAt) ||
      !Number.isSafeInteger(expiresAt) || issuedAt > now || expiresAt <= now || expiresAt - issuedAt > maxAuthorizationMs ||
      (typeof parsed.phase !== "string" || !Object.hasOwn(phases, parsed.phase)) || parsed.project !== expected.project ||
      parsed.deployment !== expected.deployment || parsed.commit !== expected.commit || parsed.hostname !== expected.hostname ||
      !host(pooledHost) || !host(directHost) || pooledHost === directHost || !identifier(privyApp) || !identifier(privyClient) ||
      !rpc || rpc.protocol !== "https:" || rpc.origin !== rpcOrigin || typeof rpcUrlSha256 !== "string" ||
      !/^[a-f0-9]{64}$/u.test(rpcUrlSha256)) return null;
  return parsed as Authorization;
}

const verdicts = new Set([
  "verified", "failed", "wrong-deployment", "capability-mismatch", "privy-configuration-mismatch",
  "rpc-configuration-mismatch", "database-configuration-mismatch",
]);

export function createDevelopmentAttestationHandler({
  environment,
  probe = (env, signal, storage) => attestDevelopmentMainnet(env, undefined, signal, storage),
  now = Date.now,
}: {
  environment: () => Environment;
  probe?: (env: Environment, signal: AbortSignal, storage: AttestationStorage) => Promise<{ status: string }>;
  now?: () => number;
}) {
  // A warm worker suppresses repeat requests within the authorization window. A
  // cold start or another worker has independent memory and may repeat the reads.
  let suppressedUntil = 0;
  let inFlight = false;
  return async (request: Request) => {
    const env = environment();
    const deployment = deploymentIdentity(env);
    const publicKey = env.DEBRO_RUNTIME_ATTESTATION_OWNER_PUBLIC_KEY;
    if (!deployment || !publicKey || publicKey.length !== 59 || request.method !== "POST" ||
        request.url !== `https://${deployment.hostname}${path}` || request.headers.get("host") !== deployment.hostname ||
        request.headers.get("content-type") !== "application/octet-stream" || request.headers.has("content-encoding") ||
        request.headers.has("origin") || request.headers.has("cookie")) return inactiveAttestation();

    let authorization: Authorization | null;
    const start = now();
    try {
      const body = await boundedRequestBody(request, AbortSignal.any([request.signal, AbortSignal.timeout(maxBodyMs)]));
      authorization = body && !request.signal.aborted ? signedAuthorization(body, publicKey, deployment, now()) : null;
    } catch {
      return inactiveAttestation();
    }
    if (!authorization || inFlight || suppressedUntil > now() ||
        authorization.pooledHost !== env.DEBRO_DEV_EXPECTED_POOLED_HOST ||
        authorization.directHost !== env.DEBRO_DEV_EXPECTED_DIRECT_HOST) return inactiveAttestation();

    const phase = phases[authorization.phase];
    if (phase.storage !== (env.DEBRO_RUNTIME_ATTESTATION_STORAGE_PROFILE ?? "quota-only")) return inactiveAttestation();

    const remaining = Math.min(authorization.expiresAt, start + maxProbeMs) - now();
    if (remaining <= 0) return inactiveAttestation();
    suppressedUntil = authorization.expiresAt;
    inFlight = true;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(remaining)]);
    try {
      const result = await probe({
        ...env,
        DEBRO_ATTEST_EXPECTED_PROJECT_ID: authorization.project,
        DEBRO_ATTEST_EXPECTED_DEPLOYMENT_ID: authorization.deployment,
        DEBRO_ATTEST_EXPECTED_COMMIT: authorization.commit,
        DEBRO_ATTEST_EXPECTED_PRIVY_APP_ID: authorization.privyApp,
        DEBRO_ATTEST_EXPECTED_PRIVY_CLIENT_ID: authorization.privyClient,
        DEBRO_ATTEST_EXPECTED_RPC_ORIGIN: authorization.rpcOrigin,
        DEBRO_ATTEST_EXPECTED_RPC_URL_SHA256: authorization.rpcUrlSha256,
        DEBRO_ATTEST_EXPECTED_WALLET_READS: String(phase.walletReads),
      }, signal, phase.storage);
      const status = signal.aborted ? "timed-out" : verdicts.has(result.status) ? result.status : "failed";
      return Response.json({ status }, { headers: privateHeaders });
    } catch {
      return Response.json({ status: signal.aborted ? "timed-out" : "failed" }, { headers: privateHeaders });
    } finally {
      inFlight = false;
    }
  };
}
