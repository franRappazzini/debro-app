# Phase 1B — Privy compatibility and SSR feasibility

> Historical evidence: the subsequent [Owner-authorized development exception](../../security/PRIVY_DEVELOPMENT_EXCEPTION.md) supersedes the Zod-only NO-GO recommendation after manual governance merge. Original results below remain unchanged; they do not validate the prepared app graph or live authentication.

Historical evidence. [Phase 1B.1](../phase-1b1/README.md) supersedes dependency
remediation status. Privy is mandatory and exclusive; only its official React/Node
SDKs and supported persistence, refresh, logout and verification APIs are approved.

Reviewed 2026-11-24 UTC for [Issue #13](https://github.com/franRappazzini/debro-app/issues/13).
Application baseline: Next.js 16.4.6, React/React DOM 19.3.0, TypeScript 5.9.3,
Node.js 26.13.1 LTS, npm 11.20.0. The offline fixture ran on macOS arm64; it is
not a platform certification. The application dependency graph is unchanged.

## Recommendation: NO-GO for the current combined integration

The latest stable SDK pair cannot currently pass DeBro's installation/security gates.
The server pattern is feasible; this is not approval to ship authentication.

1. Combined lock-only resolution fails with `ERESOLVE`: the React SDK's wallet
   dependency tree selects Solana Kit 8.6.0, but the Node SDK declares optional
   `@solana/kit` peer `^5.1.0`. No force, legacy peer flags, overrides, optional-package
   omission or SDK downgrade was used to hide the conflict.
2. The separately resolved React graph has **12 high audit findings**, propagated
   from one Zod resource-exhaustion advisory, not 12 independent vulnerabilities.
   Execution stopped before installing that graph. A successful server-only fixture
   does not establish combined compatibility.

Reconsider only after a maintained release/dependency graph resolves both gates,
then repeat browser SSR/hydration and owner-authorized development-session tests.
No change of authentication provider is proposed by this spike.

## Package and supply-chain evidence

| Package | Selected stable version | Evidence and status |
| --- | --- | --- |
| `@privy-io/react-auth` | 3.52.0, released Nov 17 | React/DOM peers `^18 || ^19`; official installation guide requires React >=18 and TS >=5. No package Node engine constraint. Published through GitHub Actions trusted publishing; no registry provenance attestation advertised. Not installed or executed. |
| `@privy-io/node` | 0.42.0, released Nov 20 | Current server SDK; documentation supports non-EOL Node >=20 LTS and TS >=4.9. Trusted publisher and provenance present. Installed only in temporary server fixture. Pre-1.0 release line: pin and revalidate upgrades. |
| `@privy-io/server-auth` | 1.32.5 | Registry marks it deprecated in favor of `@privy-io/node`; excluded. |

[Official React requirements](https://docs.privy.io/basics/react/installation),
[Node runtime support](https://github.com/privy-io/node-sdk#requirements),
[migration guidance](https://docs.privy.io/basics/nodeJS/advanced/migrating-from-server-auth).
Registry metadata, integrity hashes, peer ranges, audit payloads and lock hashes
are preserved in [dependency-evidence.json](dependency-evidence.json).

Metadata and lockfiles were resolved with `--ignore-scripts` before any SDK execution.
Neither selected SDK has an install lifecycle script. The React graph's
`@reown/appkit@1.8.19` postinstall invokes `scripts/appkit-version-check.js`.
Its tarball source was inspected without execution: it reads consumer package
metadata and reports Reown version mismatches. The graph also contains deprecated
`@safe-global/safe-gateway-typescript-sdk@3.23.1` and `axios-retry@4.5.0`.

Vulnerable Zod 3.22.4 is pinned by `@reown/appkit-wallet`; Zod 3.25.76 also arrives
through `@coinbase/cdp-sdk` and its pinned `abitype@1.0.6`. The upstream path includes
`react-auth → @walletconnect/ethereum-provider → @reown/appkit`; the nested Base
account/CDP dependency also brings Kit 8. The advisory is
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), patched in
Zod 4.6.6. A major-version override is not a demonstrated safe fix for Zod 3 consumers.
Disabling wallet UI would not remove these installed dependencies.

The server fixture lock contains 74 dependencies including platform optionals;
42 packages install on this machine. Audit: zero findings; no deprecated packages
or lifecycle-script flags. `npm ls --all` exits successfully with no invalid peers.
`npm audit signatures` verifies 42 registry signatures and 27 attestations. The
[Node SDK advisory page](https://github.com/privy-io/node-sdk/security/advisories)
has no published advisories at review time. These are point-in-time checks, not a
complete security assurance. The main app's existing ESLint peer warnings remain
separate from the Privy conflict. Static React/DOM peer-range inspection found no
19.3.0 mismatch. An inherited optional Windows ia32 Sharp binary declares Node 20
only; it is not selected on the tested macOS platform or the application Linux CI.

## What actually ran

The [offline proof](offline-proof.mjs) ran outside the repository using the
[fixture manifest](server.package.json) and [lock](server.lock.json). All signing
keys are generated in memory; only a synthetic public key reaches the local
fixture server. No credentials, real identities, Privy requests, browser SDK,
wallets or blockchain operations are involved. Do not deploy this fixture.

| Check | Result | Limit |
| --- | --- | --- |
| Combined dependency resolution | Failed, reproduced from a clean manifest | No combined install/build claim |
| React-only lock and audit | 452 dependencies; 12 high findings | Client execution intentionally blocked |
| Node SDK ESM import and verifier | Passed on Node 26 | Static synthetic ES256/P-256 verification key, not live JWKS |
| Valid JWT and rejection cases | Passed | Rejects malformed, wrong key/algorithm/type/audience/issuer, expiry, future nbf, missing sid/sub/exp/iat |
| App-client claim isolation | Helper accepts an unapproved `app_client_id` and omits it from output | Extra verified-claim enforcement required if clients are restricted |
| Next production build with Node SDK | Passed with Cache Components and Partial Prefetching enabled, strict TS | Does not include `PrivyProvider` |
| Local SSR/API request isolation | Passed for A → B → anonymous → invalid → A | Synthetic cookies via HTTP, not browser persistence |
| HTTP caching | SSR private/no-store; API explicitly private/no-store; no token serialized in HTML | Local fixture, not Vercel/CDN or browser back/forward cache |

**19 checks passed.** The route builds as partially prerendered `/`, dynamic
`/api/session`, and static framework 404. Awaited `cookies()` is beneath Suspense;
the public fallback contains no identity. Each API request verifies independently.

Reproduce in a fresh temporary directory with Node 26 (from repository root):

```sh
spike_dir=$(mktemp -d)
cp docs/spikes/phase-1b/server.package.json "$spike_dir/package.json"
cp docs/spikes/phase-1b/server.lock.json "$spike_dir/package-lock.json"
cp docs/spikes/phase-1b/offline-proof.mjs "$spike_dir/offline-proof.mjs"
cd "$spike_dir"
npm audit --audit-level=high
# Stop if the audit fails; do not install or execute an unsafe graph.
npm ci --ignore-scripts
npm audit signatures
node offline-proof.mjs
```

The script writes its disposable Next fixture in that directory and uses localhost
port 3217. Its package-name/version guard rejects running in the DeBro app root.
It has no install step and is deliberately outside the app's normal test discovery.
Re-audit before repeating: future advisory changes may correctly block reproduction.

## Official session capabilities and limits

Privy supports email/SMS OTP, passkeys, OAuth and wallet-based login; no password
system is needed or added here. [Authentication security](https://docs.privy.io/security/authentication/user-authentication)
and [React setup](https://docs.privy.io/basics/react/setup) establish the supported
SDK/provider boundary. The documented automatic wallet creation example must not
be copied into an authentication-only integration.

Access tokens are ES256 JWTs; verify signature, issuer, app audience and expiry
on the server. `verifyAccessToken` returns session/user identifiers and timestamps.
The installed SDK source pins ES256 and requires iat/exp/sid/sub; it performs no
live revocation lookup. A copied, unexpired JWT can still verify after logout.
Restricted app clients require an officially supported enforcement method from
Privy; the tested helper does not enforce or return `app_client_id`. Do not add an
independent verifier to fill that gap. The
[access-token guide](https://docs.privy.io/authentication/user-authentication/access-tokens)
contains an inconsistent “Ed25519” key description; the executed SDK uses P-256.
Its synchronous cookie examples also need `await` under installed Next.js.

[Tokens](https://docs.privy.io/authentication/user-authentication/tokens) document
short-lived access tokens (one hour default) and SDK-managed refresh tokens
(30 days default), configurable in Dashboard. Identity tokens carry user data;
they are not a replacement for fresh access authorization. Do not expose refresh
tokens to application code or extend a DeBro session beyond its verified authority.

[Cookie/SSR guidance](https://docs.privy.io/recipes/react/cookies): production
HttpOnly cookies need Privy domain approval, DNS and Dashboard configuration;
sandbox hosting domains are not automatically approved. Development cookies are
client-written and are not proof of production HttpOnly protection. Cookie presence
is only a routing hint, including `privy-session`. SameSite defaults to Strict; Lax is configurable and affects
external-entry behavior. An expired access token with a continuing session requires
a neutral client refresh route calling `getAccessToken`; application-server refresh
via Privy's refresh token is explicitly unsupported. That route must avoid loops,
validate local return paths and preserve OAuth callbacks without exempting protected
data/API authorization. No DNS/dashboard/environment settings were changed.

[Authentication state](https://docs.privy.io/authentication/user-authentication/authentication-state)
requires waiting for `ready` before treating client `authenticated` as authoritative.
A server-verified returning user must not be replaced with a login screen while the
SDK initializes. Missing/expired access authority must show only a neutral session
check while browser renewal runs; protected data waits for successful verification.
Thus no login flash is architecturally feasible, but fully authenticated SSR for
an expired access token on the first request is not guaranteed by Privy.

[Logout](https://docs.privy.io/authentication/user-authentication/logout) provides
async logout and success/error callbacks. Future DeBro logout must use Privy logout,
discard user query/router state and force fresh official server authorization.
Immediate invalidation of copied access tokens needs an explicit revocation strategy;
client logout alone must not be claimed to provide it. Live logout, multi-tab,
refresh rotation/failure, browser restart, cookie flags and SDK hydration were **not
tested**. Real development app configuration and authorized sessions are prerequisites.

## Proposed protected application architecture

These are approved direction and integration acceptance requirements, not code
implemented by this spike. See [the Brain architecture](../../brain/ARCHITECTURE.md).

- Login-first broker: unauthenticated users cannot obtain broker pages, private RSC
  payloads, APIs or mutations. A neutral unresolved-session state is distinct from
  unauthenticated. Login/session-recovery/callback endpoints remain narrowly public.
- A small DeBro-owned identity interface returns a minimal principal/session
  (subject ID, session ID, expiry). A concrete server Privy adapter owns SDK calls,
  errors, key retrieval/rotation and claim validation; a client adapter owns SDK
  readiness/refresh/logout. Do not import SDK types in domain/application rules.
  A future wallet adapter has a separate explicit-authorization interface; login
  grants no signing permission. No provider router or speculative abstraction code.
- A server-only data-access boundary verifies every sensitive read. Protected page
  bodies redirect only after the session state is resolved. APIs return 401 for
  invalid/missing credentials and 403 for insufficient authorization; Server Actions
  independently authorize. Layout/client/Proxy checks are not the sole gate.
- Use Privy's officially supported cookie/session mechanisms with owner-controlled
  setup. DeBro does not implement replacement sessions, custom refresh-token handling
  or independent JWT verification. Application adapters delegate verification to the
  official Node SDK. Report unsupported behavior to Privy. No token copies in URLs,
  logs or client DTOs.

The installed Next.js guides
[authentication](https://nextjs.org/docs/app/guides/authentication),
[authentication with Cache Components](https://nextjs.org/docs/app/guides/authentication-with-cache-components),
and [cookies](https://nextjs.org/docs/app/api-reference/functions/cookies)
were read before writing the fixture. Their version-specific bundled copies under
`node_modules/next/dist/docs/` govern over older provider examples. Use App Router
`next/navigation` and async request APIs; do not transplant Pages Router examples.

With the existing Cache Components configuration, put request-time session reads
behind Suspense with a neutral public shell. Do not use shared `use cache`, remote
caches or module-level memoization for credentials, auth decisions or private data.
Do not pass tokens as cache arguments/tags: keys may be stored in plain text.
This spike does not adopt experimental private caching or add per-user caches.
Next's client router/Activity may retain old content; logout/account switching must
clear that state and reauthorize every sensitive operation. HTTP no-store alone is
not evidence of browser-history cleanup or immediate revocation.

## Remaining integration gates

Resolve audited dependencies/peers with maintained releases, then prove actual
`PrivyProvider` SSR/hydration on this exact runtime. An owner must supply isolated
Privy development app/client settings, allowed origins/login callbacks, approved
login methods and public verification key/JWKS configuration. App secrets, if needed
for backend API operations, stay server-only and environment-isolated; offline
verification itself needs no app secret. Native HttpOnly setup needs a separately
authorized domain/DNS decision, including cookie scope that cannot mix development,
staging and production identities. No production credentials or accounts are needed
for a development test.

A later explicitly authorized integration must test valid-return no-login-flash,
expired-access/valid-refresh recovery, expired/revoked sessions, denied direct API
and RSC requests, CSRF, key rotation/outages, logout replay/multi-tab/back navigation,
and cross-user cache isolation on the actual hosting path. Until then, no production
authentication, wallet or signing feasibility is established.
