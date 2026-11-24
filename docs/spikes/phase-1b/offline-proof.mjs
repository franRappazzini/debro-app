// Run only in the isolated package described in README.md, never the app root.
import assert from 'node:assert/strict';
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyAccessToken } from '@privy-io/node';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
assert.equal(pkg.name, 'debro-privy-feasibility');
assert.equal(pkg.dependencies['@privy-io/node'], '0.42.0');
assert.equal(pkg.dependencies['@privy-io/react-auth'], undefined);
const require = createRequire(import.meta.url);
// Use the SDK's resolved JOSE implementation without adding an application dependency.
const jose = await import(require.resolve('jose', { paths: [require.resolve('@privy-io/node')] }));
const { privateKey, publicKey } = await jose.generateKeyPair('ES256');
const publicPem = await jose.exportSPKI(publicKey);
const appId = 'offline-spike-app';
const now = Math.floor(Date.now() / 1000);
let passed = 0;
async function check(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}
async function token(overrides = {}, key = privateKey, header = {}) {
  return new jose.SignJWT({ aud: appId, iss: 'privy.io', sub: 'did:privy:synthetic-a',
    sid: 'synthetic-session-a', iat: now, exp: now + 600, ...overrides })
    .setProtectedHeader({ alg: 'ES256', typ: 'JWT', ...header }).sign(key);
}
const verify = (jwt) => verifyAccessToken({ access_token: jwt, app_id: appId, verification_key: publicPem });
await check('valid ES256 token resolves narrow identity', async () => {
  const result = await verify(await token());
  assert.equal(result.user_id, 'did:privy:synthetic-a');
  assert.equal(result.session_id, 'synthetic-session-a');
});
for (const [name, claims] of [
  ['expired', { exp: now - 10 }], ['wrong audience', { aud: 'another-app' }],
  ['wrong issuer', { iss: 'another-issuer' }], ['not yet valid', { nbf: now + 600 }],
  ['missing session', { sid: undefined }], ['missing subject', { sub: undefined }],
  ['missing expiry', { exp: undefined }], ['missing issued-at', { iat: undefined }],
]) await check(`reject ${name}`, async () => assert.rejects(() => token(claims).then(verify)));
await check('reject malformed token', async () => assert.rejects(() => verify('malformed')));
await check('reject wrong signing key', async () => {
  const other = await jose.generateKeyPair('ES256');
  await assert.rejects(() => token({}, other.privateKey).then(verify));
});
await check('reject wrong JWT type', async () => assert.rejects(() => token({}, privateKey, { typ: 'other' }).then(verify)));
await check('reject wrong algorithm', async () => {
  const other = await jose.generateKeyPair('ES384');
  const jwt = await new jose.SignJWT({ aud: appId, iss: 'privy.io', sub: 'synthetic', sid: 'synthetic',
    iat: now, exp: now + 600 }).setProtectedHeader({ alg: 'ES384', typ: 'JWT' }).sign(other.privateKey);
  await assert.rejects(() => verify(jwt));
});
await check('app_client_id is not enforced by this helper', async () => {
  const result = await verify(await token({ app_client_id: 'unapproved-client' }));
  assert.equal(result.user_id, 'did:privy:synthetic-a');
  assert.equal(Object.hasOwn(result, 'app_client_id'), false);
});

// This fixture tests request isolation and Next's rendering only, not PrivyProvider.
mkdirSync('app/api/session', { recursive: true });
writeFileSync('next.config.mjs', 'export default { cacheComponents: true, partialPrefetching: true, experimental: { agentFeedback: false }, agentRules: false };\n');
writeFileSync('tsconfig.json', JSON.stringify({ compilerOptions: { target: 'ES2017', lib: ['dom', 'esnext'],
  strict: true, noEmit: true, skipLibCheck: true, esModuleInterop: true, module: 'esnext',
  moduleResolution: 'bundler', resolveJsonModule: true, isolatedModules: true, jsx: 'react-jsx',
  plugins: [{ name: 'next' }] }, include: ['**/*.ts', '**/*.tsx', '.next/types/**/*.ts'], exclude: ['node_modules'] }));
writeFileSync('app/layout.tsx', 'export default function Layout({children}: {children: React.ReactNode}) { return <html lang="en"><body>{children}</body></html>; }\n');
writeFileSync('app/session.ts', `import { cookies } from 'next/headers';
import { verifyAccessToken } from '@privy-io/node';
export async function principal() {
  const jwt = (await cookies()).get('privy-token')?.value;
  if (!jwt) return null;
  try { const claims = await verifyAccessToken({access_token: jwt, app_id: 'offline-spike-app', verification_key: process.env.SPIKE_PUBLIC_KEY!});
    return { id: claims.user_id };
  } catch { return null; }
}\n`);
writeFileSync('app/page.tsx', `import { Suspense } from 'react';
import { principal } from './session';
async function Protected() { const user = await principal(); return <p>{user ? user.id : 'Unauthenticated fixture'}</p>; }
export default function Page() { return <Suspense fallback={<p>Checking fixture session</p>}><Protected /></Suspense>; }\n`);
writeFileSync('app/api/session/route.ts', `import { principal } from '../../session';
export async function GET() { const user = await principal(); return Response.json(user ?? {error: 'unauthorized'}, { status: user ? 200 : 401, headers: {'Cache-Control': 'private, no-store'} }); }\n`);
const nextBin = require.resolve('next/dist/bin/next');
const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };
await new Promise((resolve, reject) => {
  const build = spawn(process.execPath, [nextBin, 'build'], { env, stdio: 'inherit' });
  build.on('error', reject);
  build.on('exit', code => code === 0 ? resolve() : reject(new Error(`Build exited ${code}`)));
});
const port = 3217;
const server = spawn(process.execPath, [nextBin, 'start', '--hostname', '127.0.0.1', '--port', String(port)],
  { env: { ...env, SPIKE_PUBLIC_KEY: publicPem }, stdio: 'inherit' });
const origin = `http://127.0.0.1:${port}`;
try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { await fetch(origin); ready = true; break; } catch { await delay(100); }
  }
  assert.ok(ready, 'Fixture server must start');
  const a = await token();
  const b = await token({ sub: 'did:privy:synthetic-b', sid: 'synthetic-session-b' });
  const request = (path, jwt) => fetch(origin + path, { headers: jwt ? { Cookie: `privy-token=${jwt}` } : {} });
  for (const [label, jwt, expected] of [['a', a, 'did:privy:synthetic-a'], ['b', b, 'did:privy:synthetic-b'],
    ['anonymous', undefined, null], ['invalid', 'malformed', null], ['a again', a, 'did:privy:synthetic-a']]) {
    await check(`SSR and API request isolation: ${label}`, async () => {
      const page = await request('/', jwt);
      const html = await page.text();
      assert.ok(html.includes(expected ?? 'Unauthenticated fixture'));
      for (const other of ['did:privy:synthetic-a', 'did:privy:synthetic-b'].filter(id => id !== expected)) {
        assert.ok(!html.includes(other));
      }
      assert.ok(!html.includes(jwt ?? 'malformed'));
      assert.match(page.headers.get('cache-control'), /private/);
      assert.match(page.headers.get('cache-control'), /no-store/);
      const api = await request('/api/session', jwt);
      assert.equal(api.status, expected ? 200 : 401);
      assert.equal(api.headers.get('cache-control'), 'private, no-store');
      assert.deepEqual(await api.json(), expected ? {id: expected} : {error: 'unauthorized'});
    });
  }
} finally {
  server.kill('SIGTERM');
}
console.log(`${passed} checks passed; synthetic tokens only; no Privy services contacted.`);
