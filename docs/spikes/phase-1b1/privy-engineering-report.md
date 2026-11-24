# Draft for Privy engineering — official SDK dependency blockers

Prepared 2026-11-24 UTC; **not sent**. We require official Privy React and Node SDKs
for authentication, sessions and wallets. We will not replace SDK verification,
implement custom sessions or bypass dependency/security checks.

**Environment:** Node 26.13.1 LTS, npm 11.20.0, React/DOM 19.3.0, TS 5.9.3;
application framework Next 16.4.6. Current stable SDKs: React 3.52.1, Node 0.42.0.

## Reproduce without installing or running SDK code

Copy [minimal.package.json](minimal.package.json) to `package.json` in a fresh
temporary directory, then run:

```sh
npm install --package-lock-only --ignore-scripts --strict-peer-deps
```

**Observed:** ERESOLVE. React SDK's exact WalletConnect Ethereum provider 2.26.0
requires AppKit 1.8.19 → AppKit utils 1.8.19 → optional exact Base account 2.4.0 →
CDP SDK ^1.0.0, currently 1.62.0 → Kit ^8.6.0. npm selects root Kit 8.6.0, which
violates official Node SDK's optional Kit ^5.1.0 peer.

Add normal direct dependency `"@solana/kit": "5.5.1"` and repeat the lock-only
command. **Observed:** strict resolution succeeds; CDP has its own nested Kit 8.6.0.
The full Next fixture also resolves memo/system 0.10.0 and token 0.9.0 with root
Kit 5.5.1, satisfying all current Privy Solana peers. Virtual `npm ls` and strict
`npm ci --dry-run` pass. Please confirm this is an officially supported peer matrix;
we have not inferred cross-SDK wallet/type interoperability from npm success.

Then run:

```sh
npm ls --all --package-lock-only
npm audit --json --audit-level=high
```

**Remaining blocker:** 12 high findings from
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
Zod <4.6.6 is affected; no patched stable Zod 3 is published.

| Exact consumer | Required dependency change |
| --- | --- |
| AppKit wallet 1.8.19 pins Zod 3.22.4 | Publish tested patched-Zod support; propagate coordinated AppKit version through WalletConnect and Privy's exact pins. Latest published AppKit wallet 2.0.0 still pins Zod 3.22.4. |
| CDP SDK 1.62.0 requires Zod ^3.25.76 | Publish tested support for patched Zod 4.6.6+ reachable through the Base account path. |
| CDP pins abitype 1.0.6 with Zod-3-only optional peer | Update that exact abitype requirement to a maintained Zod-4-compatible release (e.g. 1.3.0) or another upstream-supported dependency change; widening CDP's own Zod range alone is insufficient. |

[Reown #5828](https://github.com/reown-com/appkit/issues/5828) /
[PR #5830](https://github.com/reown-com/appkit/pull/5830) and
[CDP #863](https://github.com/coinbase/cdp-sdk/issues/863) /
[PR #867](https://github.com/coinbase/cdp-sdk/pull/867) are open; neither patch is
merged or published. CDP PR #867 currently leaves its exact abitype pin unchanged.
We found no matching public Privy issue in the documented searches; an internal
Privy tracking reference would help.

Fresh compatible updates, prefer-dedupe and adding a normal root Zod 4.6.7 retain
the required vulnerable Zod 3 copies. No force/legacy flags, overrides, forks,
source modifications, deprecated server-auth or SDK downgrades were used.
The combined graph was never installed or executed. Therefore combined TypeScript,
Next build, hydration and wallet compatibility remain unvalidated.

**Request:** confirm the dual-Kit peer matrix and provide an official stable SDK
dependency path consuming the upstream Zod fixes with zero high/critical audit
findings. Please include full strict-peer resolution and SDK type/runtime tests.
Our official Node-only fixture passes eight SDK verification checks and a strict
API typecheck, but it does not establish combined compatibility.

[Full experiment matrix, provenance and reproduction driver](README.md).
