// Isolated synthetic fixtures only. All identity verification uses the official SDK.
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { verifyAccessToken } from '@privy-io/node';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
assert.equal(pkg.name, 'debro-privy-feasibility');
assert.equal(pkg.dependencies['@privy-io/node'], '0.42.0');
assert.equal(pkg.dependencies['@privy-io/react-auth'], undefined);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const verificationKey = publicKey.export({ type: 'spki', format: 'pem' });
const now = Math.floor(Date.now() / 1000);
const appId = 'official-sdk-offline-fixture';
const encode = (data) => Buffer.from(JSON.stringify(data)).toString('base64url');
// This signs test input; it does not verify identity or implement an auth service.
function fixture(changes = {}, key = privateKey) {
  const input = `${encode({ alg: 'ES256', typ: 'JWT' })}.${encode({
    aud: appId, iss: 'privy.io', sub: 'did:privy:synthetic', sid: 'synthetic',
    iat: now, exp: now + 300, ...changes,
  })}`;
  return `${input}.${sign('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}
const verify = (token) => verifyAccessToken({ access_token: token, app_id: appId, verification_key: verificationKey });
let passed = 0;
const result = await verify(fixture());
assert.equal(result.user_id, 'did:privy:synthetic');
assert.equal(result.session_id, 'synthetic');
passed++;
for (const claims of [{ exp: now - 5 }, { aud: 'other' }, { iss: 'other' }, { nbf: now + 300 }, { sid: undefined }]) {
  await assert.rejects(() => verify(fixture(claims)));
  passed++;
}
await assert.rejects(() => verify('malformed'));
passed++;
const other = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
await assert.rejects(() => verify(fixture({}, other.privateKey)));
passed++;
writeFileSync('official-api.mts', `import { verifyAccessToken, type VerifyAccessTokenInput, type VerifyAccessTokenResponse } from '@privy-io/node';
const check: (input: VerifyAccessTokenInput) => Promise<VerifyAccessTokenResponse> = verifyAccessToken;
void check;
`);
const types = spawnSync(process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--skipLibCheck',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', 'official-api.mts'], { stdio: 'inherit' });
assert.equal(types.status, 0, 'Official Node SDK API must typecheck');
console.log(`${passed} official SDK verification checks and strict API typecheck passed. No services contacted.`);
