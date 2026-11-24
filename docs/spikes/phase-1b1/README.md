# Phase 1B.1 — official Privy SDK dependency remediation

> Historical evidence: the subsequent [Owner-authorized development exception](../../security/PRIVY_DEVELOPMENT_EXCEPTION.md) supersedes the Zod-only NO-GO recommendation after manual governance merge. Original results below remain unchanged; they do not validate the prepared app graph or live authentication.

Reviewed 2026-11-24 UTC for [Issue #15](https://github.com/franRappazzini/debro-app/issues/15),
building on [Phase 1B](../phase-1b/README.md). Privy remains mandatory and exclusive.
No SDK, session implementation, credential or configuration was added to the app.

## Recommendation: NO-GO for integration; peer-selection candidate identified

Explicit root `@solana/kit@5.5.1` resolves the peer conflict **without overrides**:
npm keeps Kit 5 for the official Privy SDKs and Kit 8 nested under Coinbase CDP.
This is a valid dependency-tree result, not runtime/wallet compatibility approval.
Every resolved combined graph still fails the high-severity security gate. No safe
combined install, client/server TypeScript build, browser hydration or wallet test
was possible. Do not integrate until upstream fixes are published and revalidated.

Independent review reproduced all six metadata-only cases and the eight official
Node verification checks plus strict API typecheck; no corrections were required.

The owner-ready [Privy engineering report](privy-engineering-report.md) gives the
exact required upstream changes and minimum reproducer. It has not been sent.

## Versions and strict-resolution experiments

Node 26.13.1 LTS, npm 11.20.0, macOS arm64; full experiment manifests pin Next
16.4.6, React/DOM 19.3.0, TS 5.9.3 and the existing matching type packages.
Registry `latest` at review: React SDK **3.52.1** (published today; 3.52.0 was the
previous baseline), Node SDK **0.42.0** (unchanged). No prerelease, SDK downgrade,
force/legacy peer flags, overrides, omitted dependency classes or modified SDK source.

All combined experiments used `npm install --package-lock-only --ignore-scripts
--strict-peer-deps`; none created `node_modules`. Lock-only validation uses npm's
[documented virtual tree](https://docs.npmjs.com/cli/v11/commands/npm-ls/).

| Experiment | Strict resolution | Virtual `npm ls --all --package-lock-only` | High / critical audit | Execution |
| --- | --- | --- | --- | --- |
| 3.52.0 + 0.42.0, no root Kit | ERESOLVE | No lock | Not available | Blocked |
| 3.52.1 + 0.42.0, no root Kit | Same ERESOLVE | No lock | Not available | Blocked |
| Latest pair + root Kit 5.5.1 | Pass | Pass | 12 / 0 | Blocked |
| Above + memo/system 0.10.0, token 0.9.0 | Pass | Pass | 12 / 0 | Blocked |
| Latest pair + Kit 5 + `--prefer-dedupe` | Pass | Pass | 12 / 0 | Blocked |
| Latest pair + Kit 5 + normal direct Zod 4.6.7 | Pass | Pass | 12 / 0 | Blocked |

`npm ci --dry-run --strict-peer-deps --ignore-scripts` succeeds for both Kit 5
candidates. That verifies a consistent install plan, **not an executed install**.
A subsequent compatible `npm update --package-lock-only --ignore-scripts
--strict-peer-deps` still leaves 12 high findings. npm's supported
[prefer-dedupe behavior](https://docs.npmjs.com/cli/v11/commands/npm-dedupe/)
reduces duplicate packages but cannot violate exact versions or major ranges.

[evidence.json](evidence.json) records manifests, exits, lock hashes, audit summaries,
critical dependency locations, publishers/provenance and lifecycle metadata. The
[metadata-only reproduction driver](reproduce.mjs) repeats the six primary cases:

```sh
node docs/spikes/phase-1b1/reproduce.mjs
```

Use Node 26/npm 11.20.0. The driver creates fresh temporary directories, saves logs
and never installs or executes the resolved graphs. Registry ranges may resolve
new versions later; the recorded results are a dated observation, not assertions
that the ecosystem must remain broken. No unsafe client lockfile is an app dependency.

## Solana Kit root cause and candidate

The complete path selecting Kit 8 is:

```text
@privy-io/react-auth@3.52.1
└─ @walletconnect/ethereum-provider@2.26.0                 exact
   └─ @reown/appkit@1.8.19                               exact
      └─ @reown/appkit-utils@1.8.19                      exact
         └─ @base-org/account@2.4.0                     optional, exact
            └─ @coinbase/cdp-sdk@1.62.0                 range ^1.0.0
               ├─ @solana/kit@8.6.0                    range ^8.6.0
               ├─ @solana-program/system@0.16.0         peer Kit ^8.5.0
               └─ @solana-program/token@0.16.1          peer Kit ^8.0.0
```

The React SDK's separate direct Base account resolves 1.1.1; it is the nested
**2.4.0** path above that brings CDP. CDP's Kit can be hoisted to the root when
no root Kit version is declared. That conflicts with Node SDK's optional Kit
`^5.1.0` peer; React SDK itself accepts Kit `>=3.0.3`.

Root Kit 5.5.1 satisfies both Privy peers. npm places CDP's Kit 8.6.0 and matching
program packages inside `node_modules/@coinbase/cdp-sdk/node_modules/`, preserving
its declared ranges. For the full optional Solana peer set documented by
[Privy installation](https://docs.privy.io/basics/react/installation), memo/system
0.10.0 and token 0.9.0 all declare Kit `^5.0`; these satisfy React SDK's lower
bounds and TS 5.9.3 satisfies Kit 5's `^5.0.0` peer. These are normal direct
peer selections, not downgrades of either SDK or changes to CDP's Kit 8 requirement.
Kit 5/program packages have no registry deprecation marker; no vendor runtime
certification is inferred from that fact.

The graph permits isolated Kit majors; it does not demonstrate that SDK-exported
wallet/signer types or objects can cross those boundaries. Combined declarations,
client exports, Next build and actual wallet behavior remain security-gated. Ask
Privy to confirm the supported Kit/program matrix before treating this as an
integration prescription. The reviewed official installation guidance lists these
peers but gives no Zod remediation or confirmed dual-Kit workaround.

## Exact remaining security blockers

[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) affects
Zod `<4.6.6`. Registry's newest stable 3.x is 3.25.76; no fixed 3.x release was
available. The 12 high findings are propagation of this one root advisory.

| Consumer | Published requirement | Why supported resolution cannot remove Zod 3 | Required upstream release change |
| --- | --- | --- | --- |
| `@reown/appkit-wallet@1.8.19` | `zod: 3.22.4` exact | Parent AppKit and WalletConnect versions are also exact; even published wallet 1.8.24 and latest 2.0.0 still pin 3.22.4 | Tested wallet support for patched Zod, coordinated AppKit packages, then WalletConnect and Privy pins that consume it |
| `@coinbase/cdp-sdk@1.62.0` | `zod: ^3.25.76` | Latest stable CDP still excludes patched 4.x | Tested patched-Zod support in a published CDP release reachable through the Base account chain |
| CDP's `abitype@1.0.6` | exact 1.0.6; optional Zod peer `^3 >=3.22.0` | Broadening CDP's own Zod range alone can still leave this Zod-3-only peer | CDP must also adopt a maintained abitype supporting Zod 4, e.g. published 1.3.0, or make an upstream-supported dependency change eliminating this requirement |

Adding root Zod 4 does not override these contracts: npm correctly leaves Zod
3.22.4 beneath AppKit wallet and 3.25.76 beneath CDP. Deduplication cannot turn
incompatible requirements into a single safe copy. Adding AppKit 2 or abitype 1.3
as unrelated root dependencies would likewise leave the exact nested pins intact.
Changing published source, forcing Zod 4 or installing an unmerged patch was not
attempted. The upstream Reown patch includes schema/type changes, which is concrete
evidence that a dependency-only override is not a validated compatibility fix.

Official upstream status checked via GitHub API:

- [Reown issue #5828](https://github.com/reown-com/appkit/issues/5828) and
  [PR #5830](https://github.com/reown-com/appkit/pull/5830): open, unmerged; patch
  widens wallet's Zod range and changes schemas/types. No stable fixed release.
- [CDP issue #863](https://github.com/coinbase/cdp-sdk/issues/863) and
  [PR #867](https://github.com/coinbase/cdp-sdk/pull/867): open, unmerged. Its file
  diff changes only CDP's Zod range; pinned abitype 1.0.6 remains an additional gate.
- No matching public Privy issue was found in `repo:privy-io/node-sdk is:issue kit`,
  `repo:privy-io/node-sdk ("5.1.0" OR "8.6.0" OR "zod")`, and
  `org:privy-io is:issue ("zod" OR "ERESOLVE" OR "Kit 8")`. This does not establish
  that a private/internal Privy ticket does not exist. No upstream issue was filed.

## Supply chain and executed official server checks

Both Privy SDK versions advertise GitHub Actions trusted publishing. React 3.52.1
advertises no registry provenance attestation; Node 0.42.0 does. Neither has an
install lifecycle script. Metadata for Kit/program candidates and affected packages
is preserved in evidence. The only resolved combined lifecycle package remains
AppKit 1.8.19's version-check postinstall, whose source was inspected in Phase 1B;
it was never executed. Deprecated safe-gateway SDK 3.23.1 and axios-retry 4.5.0
remain additional maintenance concerns. Do not treat optionality or disabled wallet
UI as removal of a dependency/security finding.

The unchanged safe **Node-only** fixture from Phase 1B was freshly audited and
installed with `npm ci --strict-peer-deps --ignore-scripts`: zero vulnerabilities,
42 verified registry signatures and 27 verified attestations. The new
[official Node proof](official-node-proof.mjs) passed **8 verification checks** plus
a strict TS 5.9.3 official API typecheck on Node 26: valid synthetic identity,
expired token, wrong audience/issuer, future nbf, missing session, malformed token
and wrong signing key. Built-in `node:crypto` only signs synthetic fixture input;
**all verification calls use official `@privy-io/node.verifyAccessToken`**. No
independent verifier, alternate provider or replacement session implementation.

Reproduce the safe server checks from repository root:

```sh
spike_dir=$(mktemp -d)
cp docs/spikes/phase-1b/server.package.json "$spike_dir/package.json"
cp docs/spikes/phase-1b/server.lock.json "$spike_dir/package-lock.json"
cp docs/spikes/phase-1b1/official-node-proof.mjs "$spike_dir/official-node-proof.mjs"
cd "$spike_dir"
npm audit --audit-level=high
# Stop if the audit fails.
npm ci --strict-peer-deps --ignore-scripts
npm audit signatures
node official-node-proof.mjs
```

The previous Next 16/React 19 server rendering proof remains applicable evidence
for that unchanged Node SDK; it was not relabeled as combined-client testing.
React 19/Node 26 declared peers and requirements fit the candidate, but combined
SDK TypeScript/runtime/SSR/hydration remains **unvalidated**, not merely assumed
from resolution success. Live Privy persistence, refresh, logout, app-client
restrictions and wallet behavior are still untested; use supported Privy APIs
and report limitations rather than adding replacement mechanisms.

Once upstream fixes produce a zero-high/critical graph: pin the approved official
versions and peer set in a fresh isolated fixture, verify full `npm ci`/`npm ls`,
TypeScript and Next build, official client/provider initialization and server
verification, then separately authorized development sessions and wallet tests.
Only after that evidence and separate integration authorization should the app add
its small Privy-delegating adapters. Existing application checks remain unchanged.
