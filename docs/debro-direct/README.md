# DeBro Direct — SDK + Privy integration foundation (H3B)

Isolated, Devnet-only proof of concept on `dev3`. It does **not** change the normal
brokerage app, Jupiter integration, authentication, sessions, Mainnet configuration
or the Solana program. No transaction is signed silently, broadcast or confirmed by
application code.

**Current Dev3 faucet signing state:** the Privy policy/quorum server-wallet path
was removed in favour of one server-managed Devnet keypair. See
[H3D-3G](#h3d-3g--simplified-devnet-keypair-signer-distribution-still-disabled)
and [`devnet-keypair-signer.md`](devnet-keypair-signer.md). Earlier milestone
notes below are a chronological record; the H3D-3G section is authoritative for
the signer.

## Prerequisites verified

| Check | Result |
| --- | --- |
| debro-app PR #53 merged into `dev3` | MERGED, commit `7c75c81d94d11f4ba0845771f9b7742d7d59a732`; CI green |
| debro-direct PR #15 merged into `debro-direct/dev3` | MERGED, commit `fce351b3ea61420ac2bd2496ce1bf9ba712feb49`; Rust + SDK CI green |
| Existing Privy audit exception | Unchanged; exact PR #53 exception preserved, no policy/expiry edits |

## Environment configuration (required for signing and live reads)

Both variables are public by design and must be set in Vercel Preview for `dev3`:

| Variable | Shape | Used by |
| --- | --- | --- |
| `NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL` | HTTPS URL | Kit 5 `createSolanaRpc` in `PrivyProvider`, and the isolated server-side Kit 8 read/prepare client |
| `NEXT_PUBLIC_SOLANA_DEVNET_WS_URL` | WSS URL | Kit 5 `createSolanaRpcSubscriptions` in `PrivyProvider` |

- `lib/debro-direct/rpc-config.mts` is the single validation boundary. It reads the
  variables explicitly, accepts only `https:` / `wss:` URLs with a host and no
  embedded credentials, and returns a typed failure instead of throwing at import.
- The provider sets `config.solana.rpcs["solana:devnet"]` only when both values are
  valid. Missing/invalid values omit `rpcs`, disable the prepare button and show an
  inline unavailable message; they do not crash the page or break offline CI builds.
- `lib/debro-direct/read.mts` reuses the same HTTP endpoint for the Kit 8 client.
  The SDK's fixed `DEVNET_RPC_URL` is no longer used by the app, and no endpoint is
  returned in API responses. The Devnet genesis hash is still checked on every
  read/prepare, so a configurable endpoint cannot select another cluster.
- No Mainnet endpoint or signing configuration is added. See `.env.example` for
  placeholder shapes; never commit real values or credentials.

## SDK source revision and package provenance

- Source: `franRappazzini/debro-direct`, branch `dev3`, pinned commit
  `fce351b3ea61420ac2bd2496ce1bf9ba712feb49` ("feat(sdk): unsigned v0 transaction
  serialization for external wallets", PR #15).
- Built locally from that checkout with `npm ci`, `npm run typecheck`, `npm test`,
  `npm run build`, `npm run verify:idl`, then `npm pack`.
- Committed artifact: `vendor/debro-direct-sdk-0.1.0.tgz`.
  - SHA-256: `928b069d62ee0464fca36ce6572cd9ebddb707c5619ceb7a4097a4d9e279a57d`
  - npm integrity: `sha512-YPdVcuDu09eqK8vVopR65CluipbTqxWPlw/RWvpTdAFxI1hMSmqhQXVp20coqkkH4y0skdSzqGBOkA2FQni+jQ==`
  - Contents: `dist/`, `idl/`, `README.md`, `package.json` only.
  - Not published to npm; installed by `file:` path from the repository.
- Lockfile records `resolved: file:vendor/debro-direct-sdk-0.1.0.tgz` and the
  integrity above, so `npm ci`, GitHub CI and Vercel install the exact artifact.
- `tests/debro-direct-sdk.test.mts` asserts artifact hash, lockfile provenance,
  pinned deployment addresses and deterministic unsigned wire output.

### Rebuild the SDK from source

```sh
git clone git@github.com:franRappazzini/debro-direct.git
cd debro-direct
git checkout fce351b3ea61420ac2bd2496ce1bf9ba712feb49
cd sdk
npm ci
npm run typecheck
npm test
npm run build
npm run verify:idl
npm pack --pack-destination ../..
# Copy the resulting debro-direct-sdk-0.1.0.tgz into debro-app/vendor/, then
# run npm install in debro-app and review package.json/package-lock.json changes.
```

The rebuilt tarball hash must match the recorded SHA-256. A different hash means
the source revision, toolchain or npm version changed and the artifact needs
review before replacement.

## Kit 5 / Kit 8 compatibility

- App root continues to use `@solana/kit` **5.5.1**, with
  `@solana-program/memo@0.10.0`, `system@0.10.0` and `token@0.9.0` unchanged.
- The SDK keeps `@solana/kit@8.6.0` and `@solana-program/token@0.18.0` nested under
  `node_modules/@debro-direct/sdk`. A scoped npm alias
  `@debro-direct/solana-kit = npm:@solana/kit@8.6.0` gives the isolated,
  server-only client layer an explicit Kit 8 RPC factory. Root resolution was
  verified with `npm ls @solana/kit @solana-program/token`: root Kit 5, SDK and
  alias Kit 8, and Privy peers on Kit 5.
- `npm ci` after removing `node_modules` succeeded. No peer override, forced
  hoist or dependency upgrade was added. The pre-existing ESLint peer warnings
  and unapproved Reown postinstall warning remain and were not bypassed.
- SDK `Address`, `Instruction`, `Rpc` and `UnsignedTransactionBytes` types stay
  inside `lib/debro-direct/read.mts`, `prepare.mts` and the SDK boundary. API DTOs
  are plain strings/booleans; client components import only the pure helpers in
  `config.mts`, `address.mts`, `rpc-config.mts`, `wire.mts`, `view.mts` and
  `wallet/contract.mts`. Privy's RPC clients are created from the root Kit 5
  factories; the SDK/alias keep Kit 8 only on the server.
- With `cacheComponents: true`, route segment config (`dynamic`, `runtime`) is
  rejected. Both new route handlers rely on Next.js request-time defaults, and
  the page wraps its live Devnet read in `<Suspense>` after `connection()`.

## Privy signing-interface findings

Official APIs used (`@privy-io/react-auth@3.52.1`):

- `useWallets()` from `@privy-io/react-auth/solana` returns
  `ConnectedStandardSolanaWallet[]`, ordered most-recent-first. There is no
  supported Solana `setActiveWallet` in v3, so the adapter selects locally:
  explicit user choice, then exact signer match, then first wallet.
- `usePrivy()` supplies `ready`, `authenticated`, `user` and `connectWallet`;
  authentication never authorizes signing by itself.
- `useSignTransaction()` is called with
  `{ transaction: Uint8Array, wallet, chain: "solana:devnet" }` and returns
  `{ signedTransaction: Uint8Array }`. This is the documented path for **all**
  connected wallets, embedded and external. Inspecting the installed
  `@privy-io/react-auth@3.52.1` / `@privy-io/js-sdk-core@0.81.0` bundles confirms
  that the hook forwards to `ConnectedStandardSolanaWallet.signTransaction`,
  which adds the connected account and calls the wallet's
  `solana:signTransaction` Wallet Standard feature. A previous direct
  `raw.signTransaction(...)` branch for external wallets was removed: it
  bypassed the documented API without changing the returned shape. The SDK
  README's `sendSignedTransaction` and `confirmTransaction` calls are pseudocode
  and were **not** used.
- Devnet context is checked in four places: Privy config
  (`externalWallets.solana.chain = "solana:devnet"`, preserved unchanged), each
  candidate wallet's `standardWallet.chains`, the explicit
  `chain: "solana:devnet"` passed to `signTransaction`, and the RPC genesis hash
  before any server read. `config.solana.rpcs["solana:devnet"]` supplies the
  required Kit 5 `rpc` and `rpcSubscriptions` clients; without it Privy throws
  `No RPC configuration found for chain solana:devnet`.
- The adapter verifies `wallet.address === prepared.feePayer` exactly before
  signing. Every non-verified, non-rejected outcome carries one closed internal
  code (`unsupported-feature`, `unsupported-version`, `unsupported-network`,
  `signer-mismatch`, `unexpected-response-shape`, `signature-count`,
  `transaction-version`, `message-mismatch`, `malformed-response`,
  `invalid-signature`, `wallet-error`). Previously every parser failure and a
  non-`Uint8Array` response shared the single `malformed-response` code, which
  made the real external-wallet failure indistinguishable. The trading panel
  maps only closed codes to fixed i18n copy, so unsupported capabilities, wrong
  signer/network and each structural failure produce clear, actionable errors;
  raw wallet/SDK error text is never rendered. Rejection and verified statuses
  keep their existing copy.
- Offline bridge tests confirm that the exact base64 wire produced by the client
  (both full-wire and rebuilt-raw-signature paths) is accepted by the server's
  independent `verifiedTradeSignature`, and that wrong-signer or modified
  messages are rejected by both boundaries.
- External Web3 wallets that advertise `solana:signTransaction` also sign through
  `useSignTransaction()`, which calls the official
  `ConnectedStandardSolanaWallet.signTransaction({transaction, wallet, chain: "solana:devnet"})`
  wrapper of the Wallet Standard feature. Capability inspection happens **before**
  any signature request: the feature must exist, its `supportedTransactionVersions`
  must include v0 (legacy-only is rejected), and `standardWallet.chains` must
  contain Devnet. Exact-signer and Devnet guards are unchanged.
- A signed-wire response must be v0, contain exactly one non-zero signature slot
  and preserve the compiled message bytes byte-for-byte. A sign-only wallet that
  returns a bare 64-byte Ed25519 signature is accepted **only** when that
  signature verifies over the exact original message; the wire is rebuilt as
  `[1][signature][original_message_bytes]` without recompiling or altering any
  message byte. `inspectSignedWire` remains purely structural; the real
  Ed25519 check uses `@solana/kit` `verifySignature` with WebCrypto in
  `wallet/signature.mts` against the expected signer's 32-byte public key.
- Only a response that passes both structural checks **and** real Ed25519
  verification is reported as `verified` and returned with a broadcastable v0
  wire. Wrong signer, modified message, malformed responses and raw signatures
  that cannot be verified are rejected. The server still independently verifies
  the submitted wire with `verifiedTradeSignature` before any send; this client
  check does not bypass or weaken that boundary.
- Signing responses are normalized only at the boundary: a `Uint8Array`,
  `ArrayBuffer`, byte array, base64/base58 text or a single-output
  `{signedTransaction}` wrapper is decoded to bytes. Every accepted form is
  still verified against the exact original message and expected signer. All
  other containers fail closed with an actionable error.
- One privacy-safe `debro_direct_wallet_sign_response` console line per outcome
  records only closed codes and structural facts (container kind, byte/text
  length, exact-64 flag, signature count and prefix-canonicality, v0 header and
  message-equality flags, parser classification). Every outcome also reports a
  closed `messageDiffCategory` (`none`, `version`, `header`, `fee-payer`,
  `account-keys`, `recent-blockhash`, `instruction-count`,
  `instruction-program`, `instruction-accounts`, `instruction-data`,
  `lookup-section`, `non-canonical`, `unparseable`) plus bounded counts,
  comparison booleans (including version and lookup-address equality) and the
  first differing instruction index. When the returned message has **additional**
  instructions, closed counters classify them as Compute Budget
  set-compute-unit-limit, set-compute-unit-price, other Compute Budget, or
  unknown-program, plus the number of added account keys and whether every added
  instruction is a **known** Compute Budget limit/price instruction
  (`addedInstructionsAllComputeBudget`; `addedInstructionsAlignment` reports
  whether the reviewed sequence was matched or only assumed by fallback). The
  fixture limit/price values are simulated wallet output, **not** an approved
  DeBro compute/fee policy — no such policy exists in this repository, and these
  instructions are never added to the reviewed transaction. Program ids and
  instruction data are compared internally and never emitted. No address, blockhash value,
  instruction data, signature, transaction byte, encoding, wallet name or raw
  SDK error is emitted.
- A response whose one-signature shortvec prefix is re-encoded in a non-canonical
  multi-byte form is classified `non-canonical-message`, never as a changed
  transaction field. It fails closed: a wallet cannot substitute a re-serialized
  wire, and the server verifier's exact-byte check remains authoritative.
- No private keys, embedded-wallet export, authority wallet, automatic signing,
  `signAndSendTransaction`, simulation, send or confirmation is used anywhere.

## Wallet state isolation

`app/debro-direct/direct-wallet-panel.tsx` mounts fresh, address-keyed balance and
preparation panels for each selected wallet. Snapshots, prepared bytes, signature
outcomes, errors and busy state are additionally scoped to the requesting wallet
by `lib/debro-direct/wallet/state.mts`. Stale in-flight fetch/sign responses and
state from a previously selected wallet (including after switching back) cannot
be displayed under a different wallet. The exact-signer check in the Privy adapter
is unchanged.

`PreparePanel`'s mounted ref is set to `true` on every effect setup and `false`
on every cleanup, so React Strict Mode's extra setup/cleanup/setup cycle still
leaves it mounted. A component-level test simulates that cycle with mocked wallet
signing and RPC, verifies that only a cryptographically verified result is
eligible for submission, and confirms that a response resolving after unmount
changes nothing and never requests a signature.

## Devnet read results

See [`../evidence/debro-direct/README.md`](../evidence/debro-direct/README.md) and
the machine-readable [`devnet-read.json`](../evidence/debro-direct/devnet-read.json).
Summary from the pinned SDK against `https://api.devnet.solana.com` (genesis
`EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`):

- Market `976z3x…deq3e8`, program `debNap9…RwFvRk`, dSTOCK/dUSDC mints verified,
  SPL Token program, lot size `10000`, tick `100`, 6/6 decimals, version 1, bump 255.
- Zero open bid/ask orders at check time; the page shows a clear empty state.
- Sample wallet `F32MTt…RVf` has both associated token accounts with balances
  `999960000` dSTOCK atoms and `1000008500` dUSDC atoms.
- Live `demo-bid` preparation produced a 470-byte unsigned v0 transaction with a
  single zeroed signature slot for the exact sample signer. Nothing was sent.
- Live `onboard` preparation for an already-onboarded maker failed closed with
  `MAKER_STATE_ALREADY_EXISTS`, as intended.

## Integration architecture and future demo-token faucet

- `app/debro-direct/` is an isolated route with its own layout, styles, i18n keys
  and navigation. The nav already includes a disabled "Demo tokens" entry labelled
  "Planned for a later milestone", so the future page fits without restructuring.
- `lib/debro-direct/` owns Devnet config, SDK reads, unsigned preparation, DTOs and
  the wallet contract. `wallet/privy-adapter.tsx` is the only Privy-aware module.
- `readDevnetSnapshot` uses `prepareMakerOnboarding` to return both demo token
  balances and per-mint associated-token-account existence. A future faucet page
  can reuse this to decide whether an ATA must be created before distributing
  tokens, and to refresh balances afterwards.
- Planned faucet approach (not implemented here): a separately controlled,
  prefunded Devnet distribution wallet with a small server-side per-wallet daily
  cap and idempotency, transferring existing fictional dSTOCK/dUSDC to the
  connected wallet and creating missing ATAs as needed. The existing mint/upgrade
  authority private key must never be imported into the frontend or a public
  faucet backend; no minting endpoint, funding transaction or claim button is
  included in this milestone. Final UI: connected wallet, two balances, one
  request action.

## Known limitations and next steps

- No transaction is broadcast or confirmed by the client. The signing response
  is now checked structurally **and** cryptographically with a maintained
  Ed25519 verifier (`@solana/kit` WebCrypto) against the fee-payer public key and
  exact message before the UI will submit anything. The server repeats that
  verification independently. Submitting, confirming and reconciliation remain
  separately gated server-side steps.
- Signing status text is only shown after a user starts a signing operation. The
  former pre-signing "Privy signTransaction was called…" claim was removed, and
  raw onboarding JSON was replaced with a human-readable setup state: missing
  dSTOCK/dUSDC associated token accounts are the expected initial state of a new
  wallet. The faucet remains a later, separately authorized milestone.
- Live wallet/signature validation with real Privy credentials and a human wallet
  interaction remains owner-gated: CI uses a synthetic app ID and no Dashboard,
  secrets, OTPs or private keys are accessed by agents.
- `config.solana.rpcs` is now configured from the validated environment. Missing
  or invalid RPC settings, wallet capability failures, wrong networks, RPC errors,
  user rejections and unexpected signing responses are rendered inline without a
  full-page crash; all states remain wallet-scoped and signer-checked.
- The page exposes `onboard` preparation with a fallback to a tiny unsigned
  `demo-bid`; there are no trading forms, orderbook, faucet or Mainnet paths.
- Next steps: owner-configured isolated Devnet Privy app for live embedded-wallet
  signing evidence; then a separate faucet PR; then (only if separately
  authorized) any sending/confirmation work.

## H3D — demo-token faucet (implemented, distribution disabled)

Issue #60 / draft PR target `dev3`. The user-facing section and a server-side
claim pipeline exist, but **no faucet key, transaction, signature or transfer is
sent by this milestone**. Activation requires Owner provisioning and a durable
claim store that is not yet available.

### Verified Devnet assets (read-only inspection)

| Mint | Program | Decimals | Supply (atoms / tokens) | Mint authority |
| --- | --- | --- | --- | --- |
| dSTOCK `6mgRpCZ…8tw5Tb` | SPL Token `TokenkegQ…VQ5DA` | 6 | `2000000000` / 2,000 | `frannq65…Uys` |
| dUSDC `GiuSvgA…pbkWe2` | SPL Token `TokenkegQ…VQ5DA` | 6 | `2000000000` / 2,000 | `frannq65…Uys` |

Both mint accounts are 82-byte initialized SPL mints with no freeze authority.
Genesis hash during inspection: `EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG`.
The deployed program's ProgramData account (owner `BPFLoaderUpgradeab1e11111111111111111111111`)
reports upgrade authority `frannq65UH1SSUTEikChgy5h6xrx11pNpWyZ3bytUys`, which
is the same public address as the correctly decoded mint authority of both
mints. An earlier decoder bug (reading bytes 0–31 instead of the COption at
0–3 and key at 4–35) reported a truncated `4uQeVq2H…DDcDcDz`; that value was
never an authority. Both roles are verified from current on-chain state and
rejected as distributor addresses. Neither authority key was accessed or changed.
The previously observed sample wallet holds `999960000` dSTOCK and `1000008500`
dUSDC atoms. A public `getTokenLargestAccounts` query was rate-limited (HTTP 429),
so the exact remaining holder inventory was not enumerated; distributor inventory
must be read from its own ATAs after provisioning. No wallet in this repository
or its documentation is designated as a faucet distributor. No replacement mint
or program redeployment was created.

### Proposed amounts and budget

- Fixed per claim: **2 dSTOCK** (`2000000` atoms) and **20 dUSDC** (`20000000`
  atoms); users cannot choose amounts.
- Cooldown 24 hours, at most 1 claim per wallet and 3 per user per day, at most
  **1,000 claims globally** (2,000 dSTOCK and 20,000 dUSDC, leaving 50% of the
  owner-reported inventory as a reserve; see H3D-3D below).
- Distributor SOL floor: `0.01` SOL, covering two recipient ATA creations and
  two transfers with headroom. The distributor, not the recipient, pays ATA rent.
- Configuration is validated only on the server; the public status endpoint
  returns amounts, cooldown and an unavailable reason, never endpoints/secrets.

### Architecture and gates

- `lib/debro-direct/faucet/` holds pure policy, access rules, amount, mint,
  reconciliation and status helpers plus server-only config, Privy access and
  read-only inventory modules. The SDK's isolated Kit 8 client is reused for
  reads; no root Kit change or dependency was added.
- Recipient ownership is verified from the official Node SDK access-token result
  plus the Privy user's associated Solana wallets — an arbitrary browser address
  is never trusted. Per-wallet/user limits, cooldown, global budget, idempotency
  key and replay checks are evaluated against a durable-store snapshot interface.
- Devnet genesis, exact mint/program/decimals, distributor inventory, SOL floor
  and recipient ATA status are read before any decision. Confirmation and exact
  per-token balance deltas are used for reconciliation; submission is never
  reported as delivery.
- At this historical milestone every claim path terminated at
  `distribution-not-activated`: there was no key import, instruction builder,
  signer, sender, simulator or airdrop call in the faucet code. Later milestones
  added the gated payout pipeline described below.

### Required environment variables (names only)

`DEBRO_DIRECT_FAUCET_ENABLED`, `DEBRO_DIRECT_FAUCET_OWNER_APPROVED`,
`DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS`, `DEBRO_DIRECT_FAUCET_COOLDOWN_MS`.

At this historical milestone no distributor private key was read from the
environment and there was no `DEBRO_DIRECT_FAUCET_DISTRIBUTOR_KEY` activation
variable: raw key material was never provisioned to the application, logged,
committed or read by a faucet module. A later, separately authorized change was
required to provision a bounded sign-only path for the existing distributor.

Superseded by H3D-3G below: the isolated Dev3 signer now reads exactly one
server-only keypair secret (`DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64`), still
behind the activation gates. See `.env.example` for disabled placeholders.

### Blocker requiring Owner decision

This repository has no database client, migrations or persistent claim store, and
the operating contract forbids adding infrastructure or destructive migrations
without Owner authorization. An in-process map would not be durable across
serverless instances and is explicitly rejected. Therefore real distribution is
blocked even after configuration and approval; only non-distributing portions
are implemented. This is reported rather than worked around.

### Manual activation steps for the Human Owner

1. Create a **new**, isolated Devnet distributor wallet, distinct from the mint
   authority `frannq65…Uys` (also the program upgrade authority) or any market
   account. Never import either authority key.
2. Using a separately controlled, human-authorized process, transfer existing
   dSTOCK/dUSDC into that wallet's ATAs and fund it with at least `0.01` Devnet
   SOL. Verify the resulting balances and genesis hash.
3. Approve and provision a durable claim store (unique idempotency key, atomic
   insert, claim states and signatures) and its migration; authorize the
   infra/dependency change explicitly.
4. Set the four variables above in the isolated `dev3` Vercel environment only,
   including the exact owner-approval value, then redeploy. Do **not** set a
   private-key variable; none is read.
5. Review the signed-transaction/key-handling implementation in a separate,
   explicitly authorized change. Until then this PR's activation gate remains in
   place and no token can move.

### H3C interface corrections

- Completed signing responses show verified-signing text: a response is only
  reported as verified after Ed25519 verification against the exact message and
  fee payer. This supersedes the earlier "NOT cryptographically verified"
  disclaimer for this flow.
- The prepared-details label is "Maker State PDA"; the market card keeps
  "Market PDA".
- The duplicate future-faucet note was removed from the balances panel.

## H3D-2 — durable faucet claim storage (distribution still disabled)

A dedicated PostgreSQL claim ledger is implemented and tested against a real
disposable database. It is **not connected to the public claim endpoint**: every
public claim path still ends at the existing activation gate or
`distribution-not-activated`. No token construction, signing, sending, airdrop,
minting or on-chain account creation exists in this repository.

### Dedicated database configuration

- Variable: `DEBRO_DIRECT_FAUCET_DATABASE_URL`. It is server-only; it is never
  prefixed with `NEXT_PUBLIC_`, never reused from the brokerage
  `DATABASE_URL`/`POSTGRES_URL`, and never returned by an API, logged or
  committed. `.env.example` contains the name and a blank placeholder only.
- `lib/debro-direct/faucet/database-config.mts` parses and validates the URL.
  It requires a PostgreSQL scheme, host, user, password and an explicit
  database name (never assumed, for example never hardcoded to a Neon default).
  A missing or malformed value throws before any socket opens.
- Remote hosts must use TLS (`sslmode` `require`, `verify-ca` or `verify-full`);
  `sslmode=disable` is refused off loopback. Only loopback hosts may opt out,
  for disposable local/CI test databases. The client uses postgres.js with
  prepared statements disabled for Neon pooler compatibility.
- The only environment reader is `lib/debro-direct/faucet/database.mts`, marked
  `server-only`. `durable-store.mts` is the `server-only` store entry point.
  There is no fallback host, database or Neon branch.

### Migration

`db/migrations/0001_debro_direct_faucet.sql` is the single additive migration.
It creates schema `debro_direct`, the `faucet_claims` ledger, three lookup
indexes, and a one-row `faucet_claim_lock` mutex seeded idempotently. It uses
only `CREATE ... IF NOT EXISTS` and a conditional `INSERT`, contains no
destructive statement, and touches no brokerage table. Reapplying it is safe;
the real-database test suite applies it twice.

Before any migration, verify the target branch read-only. The Owner-provided
identity is Neon project `debro-app`, project ID `super-mud-73300074`, branch
`preview/dev3`, branch ID `br-wispy-bar-bb18dppg`. Confirm all four values in
the Neon dashboard/API and inspect the current schema before planning changes;
never use the `main` branch, never create another project or branch, and never
assume a database name that is not present in the provisioned URL. No agent has
applied this migration to any Neon branch.

After explicit Human Owner approval, the Owner sets the branch-scoped variable
in the isolated `dev3` Vercel environment and applies the reviewed file from a
controlled session with the URL exported but not printed:

```sh
psql "$DEBRO_DIRECT_FAUCET_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/migrations/0001_debro_direct_faucet.sql
```

Verify with read-only queries: list `information_schema.columns` for
`debro_direct.faucet_claims`, check the status and signature CHECK constraints,
check the three `faucet_claims_*_created_idx` indexes, and confirm that
`debro_direct.faucet_claim_lock` contains exactly one row with `id = 1`. The
integration suite runs the same assertions on a disposable local database.

### Claim schema

| Column | Purpose |
| --- | --- |
| `idempotency_key` (text, PK) | Exactly one reservation per client key. |
| `privy_user_id` (text, NOT NULL) | Server-verified Privy user for per-user caps. |
| `wallet_address` (text, NOT NULL) | Verified recipient wallet for cooldown/wallet caps. |
| `status` (text, NOT NULL) | `pending`, `confirmed` or `failed` only. |
| `transaction_signature` (text, nullable) | Recorded only from reconciliation; required for `confirmed`. |
| `created_at`, `updated_at` (timestamptz, NOT NULL) | Cooldown, daily windows and audit ordering. |

No auth token, private key or unnecessary personal data is stored.

### Transaction and locking strategy

Every reservation goes through one `sql.begin` transaction in
`durable-store-core.mts`:

1. Lock the singleton row with `SELECT id FROM debro_direct.faucet_claim_lock
   WHERE id = 1 FOR UPDATE`.
2. Read the claim ledger while holding the lock.
3. Reuse the existing pure `evaluateClaim` policy, including replay and key
   conflict detection; deny without writing anything. The decision time comes
   from a server clock, never from a caller-supplied timestamp, so a future- or
   past-dated request cannot escape the cooldown or daily caps.
4. Insert exactly one `pending` claim with a null signature on allow.
5. Commit; any error rolls the whole transaction back and releases the lock.

Two requests with different keys therefore cannot both observe the same free
quota. `list`, `find` and `update` never create a reservation, and the
`ClaimStore.insertIfAbsent` compatibility method delegates to the same locked
reservation path. The fixed policy is unchanged except for the global cap:
2 dSTOCK and 20 dUSDC, 24-hour cooldown, one claim per wallet per day, three
per Privy user per day and 1,000 claims globally (see H3D-3D below). Users
cannot choose amounts.

### Idempotency, cooldowns and error recovery

A replayed key for the same user and wallet returns the stored claim without
creating another row; the same key from a different user or wallet is rejected.
`pending` and `confirmed` claims keep their quota; `failed` claims do not count
toward limits, while the global cap counts all non-failed claims.

Database errors fail closed: there is no in-memory fallback and no retry that
turns an uncertain claim into a new payout. A `pending` row keeps its reservation
until a human reviews it and a separately authorized reconciliation step updates
it with an exact confirmed signature and verified balance deltas. Never mark a
claim `confirmed` because a transaction was merely prepared or submitted, and
never resubmit a pending claim as a fresh reservation. Inspect rows with `find`
and `list`, fix the underlying configuration/database issue, and only then use
`update` for a reviewed record.

### What remains before distributing Devnet tokens

1. The Owner provisions the branch-specific database URL and applies the
   migration as described above.
2. A separate, explicitly authorized change wires the server-only store into
   the claim pipeline and replaces the remaining activation gates.
3. A separately reviewed implementation handles a new, isolated distributor
   wallet, exact transaction construction, signing, submission and on-chain
   reconciliation. The mint/upgrade authority key must never be used.
4. Owner-controlled configuration and live Devnet validation then follow. Until
   all of that is done, the public button is disabled and the claim endpoint
   rejects every request.

## H3D-3C — offline SPL payout instructions (no transfer possible)

`lib/debro-direct/faucet/payout-instructions.mts` prepares, but never executes,
the SPL steps for one fixed Devnet demo-token payout. It is pure: no environment
variable, key, signer, blockhash, RPC, simulation, send, airdrop, mint or
database write. No public route imports it.

The caller supplies previously validated distributor, recipient and token-account
state; the builder revalidates every address, the allowed distributor (never the
mint/upgrade authority, program or either mint), `distributor !== recipient`,
the exact two mints, the standard SPL Token program, distributor ownership and
sufficient integer balances, and derives recipient associated token accounts
locally with the token package's `findAssociatedTokenPda`. Supplied destination
addresses are checked against that derivation rather than trusted.

Instruction order is deterministic:

1. Idempotent associated-token-account creation for each missing recipient ATA,
   with the distributor as the writable-signing payer (account role only, no
   signer object or key). Existing ATAs produce no duplicate creation.
2. `transferChecked` for exactly `2,000,000` dSTOCK atoms, then exactly
   `20,000,000` dUSDC atoms, both at six decimals, with the distributor as
   read-only transfer authority and the derived recipient ATAs as destinations.

The ATA creation instruction is composed from the installed token package's
exported data codec plus Kit account roles because its generated helper requires
a `TransactionSigner`, which offline preparation must not hold. The output is an
instruction collection and public metadata (`feePayer`, `authority`, recipient,
token program, verified Devnet genesis hash and per-token amounts) only. Nothing
here can sign, broadcast or confirm; a separately authorized future milestone
would have to add that. The faucet stays disabled (`available: false`) and no
route, claim, balance or database record is changed by this capability.

## H3D-3D — increased global claim budget (distribution still disabled)

The Human Owner funded the dedicated Devnet distributor wallet
`fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN` and reported final balances of
**4,000 dSTOCK** and **40,000 dUSDC**. These inventory figures were supplied by
the Human Owner; the application has **not** independently verified the current
on-chain balances of that wallet. No token was minted or transferred by this
change.

Four distinct quantities must not be confused:

| Quantity | Value | Notes |
| --- | --- | --- |
| Fixed amount per claim | 2 dSTOCK (`2000000` atoms) and 20 dUSDC (`20000000` atoms) | Unchanged. Users cannot choose amounts. |
| Global claim limit | **1,000 lifetime claims** (up from 25) | All non-failed (`pending` and `confirmed`) historical claims count; `failed` claims still do not. No reset, rolling window or replenishment. |
| Actual distributor token inventory | 4,000 dSTOCK and 40,000 dUSDC reported by the Human Owner | Owner-reported only, not independently verified by the application. Theoretically supports 2,000 full claims. |
| Recipient wallet limits | 24-hour cooldown, at most 1 claim per wallet and 3 per user per day | Unchanged. Idempotency and replay checks are unchanged. |

A 1,000-claim budget spends **2,000 dSTOCK** and **20,000 dUSDC**, leaving the
other 50% of the owner-reported inventory as a reserve.

`DEFAULT_CLAIM_POLICY.globalMaxClaims` in
`lib/debro-direct/faucet/policy.mts` is now exactly `1000`. The PostgreSQL
contention tests use a test-only policy with `globalMaxClaims: 25` so the
small-cap concurrency checks stay small and deterministic; the production
default is never lowered in those tests. The public claim route remains
hard-disabled (`distribution-not-activated`), and no reservation, payout,
signing, transfer or on-chain state change is enabled by this policy update.

## H3D-3E1 — read-only payout preflight (distribution still disabled)

`lib/debro-direct/faucet/payout-preflight.mts` is a server-only, read-only step
that runs before any offline payout preparation. It checks the Devnet genesis
hash, the exact dedicated distributor, both mint accounts, both distributor
source ATAs (program, mint, authority, initialized state and balance), the
derived recipient ATAs (and any existing recipient account's program, mint and
authority), and the distributor's SOL against both the configured floor and the
RPC-quoted rent exemption for every missing ATA. Recipient token-account
addresses and balances are never supplied by a caller.

A successful check returns `ready` with verified source/recipient account data,
whether ATA creation is required, the RPC-quoted rent and estimated cost, and
the offline instructions produced by the unchanged
`buildFaucetPayoutInstructions()`. Any failure returns `unavailable` with a
safe reason code only. Fixed amounts (2 dSTOCK / 20 dUSDC), the 1,000 global
cap, reservation logic, PostgreSQL and the disabled public claim route are
untouched. There is no key access, signer, signing, sending, simulation,
minting, transfer or database write.

A one-off read-only Devnet RPC check (not application code) on 2026-11-26
observed the distributor's two source ATAs holding `4000000000` dSTOCK atoms
(4,000 dSTOCK) and `40000000000` dUSDC atoms (40,000 dUSDC), with
`8999990000` lamports for fees and ATA rent. A synthetic recipient with no ATAs
returned `ready` with two idempotent ATA creations and two checked transfers.
Nothing was signed, submitted or written on chain.

## Gated Devnet faucet execution

The claim endpoint requires a Privy bearer token, verifies the wallet belongs
to that session, and reserves through the existing atomic claim store. The
fixed 2 dSTOCK and 20 dUSDC payout is assembled from fresh Devnet preflight
data. It simulates unsigned, validates the distributor signature locally, and
records the signature, message hash, blockhash and expiry before the process
that won the database write can submit once.

Repeated requests reconcile the same attempt. Confirmation requires a
finalized transaction with the exact payout message and per-transaction token
effects. Finalized transaction failures release the reservation. Missing
history, timeout, expiration and inconclusive responses leave the reservation
pending. A journaled payout of unknown outcome holds subsequent requests for
that wallet even after the daily window. The store can expire an old reservation
only while it has no signature or journal entry and holds the same row lock
as preparation.

The browser saves the claim idempotency key for its current account and wallet.
The status action can also look up a pending journal entry for the authenticated
wallet. Recovery of an ambiguous payout uses its recorded signature plus
finalized Devnet evidence. Do not delete the attempt, recreate the claim,
or derive a replacement transaction from an expired blockhash.

Activation requires the exact dedicated distributor, an approved signer
provider, a healthy database with migration
`0002_debro_direct_faucet_payout_attempts.sql`, and Owner approval in the
`dev3` Vercel Preview. The signer provider is currently unprovisioned. The
activation readiness probe checks the baseline schema and, before any payout,
also requires the journal table plus the runtime schema/table privileges; table
existence alone is not sufficient.

Before any activation the Owner must validate: the isolated database schema,
least-privilege runtime role and commit durability; a trusted Devnet RPC whose
genesis hash is checked on every preparation and send; and a bounded sign-only
provider for the existing distributor public address that cannot independently
broadcast a transaction. Owner approval is required to apply the migration to
`preview/dev3`, select and provision that provider, or execute a funded Devnet
canary. Keep the activation flag off to stop submissions.

Preserve the journal for read-only investigation and reconciliation while a
blockhash is live: the recorded intent and signature are reconstructible and
must not be overwritten, deleted or replaced with a new transaction. Disable
only the provider’s signing permission if compromise is suspected, and preserve
the stored signatures and chain evidence.

Operator runbook for stopping distribution:

1. Turn `DEBRO_DIRECT_FAUCET_ENABLED` off in the `dev3` Vercel environment and
   redeploy. Confirm `GET /api/debro-direct/faucet/status` reports
   `available: false` with reason `disabled` and a `storageStatus`; the disabled
   status path is authoritative even if the database is healthy.
2. Enumerate **all** enabled Vercel deployments for the project, not just the
   current preview. Older enabled deployments still contain the prior build and
   must each be disabled or redeployed with the flag off; turning the flag off
   on one deployment does not stop the others.
3. Revoke the provider's signing permission if further sends must be prevented.
   Do not delete journal rows or unwind pending claims manually; reconcile them
   with finalized Devnet evidence.

Owner-controlled merge path: this work is a sensitive draft PR targeting `dev3`.
CI auto-merge jobs skip drafts, and the PR must remain a draft until the
independent reviewers and Final Approver have passed the exact head. The Human
Owner performs the manual merge only after that review barrier and green CI;
no agent merges, marks ready, provisions secrets, applies the Neon migration or
enables a live signing path. The disabled default, null signer provider and all
Owner gates are intentional in this change and must not be removed to make a
check pass.

## H3D-3F — Privy server-wallet signer adapter (superseded by H3D-3G)

**Superseded:** this adapter, its policy/quorum requirements and its provisioning
script were removed by H3D-3G below. This section is retained only as history.

A server-only adapter implemented `FaucetPayoutSigner` with the installed
`@privy-io/node@0.42.0` `wallets().solana().signTransaction()` API. DeBro still
submits and reconciles; Privy only signs the exact compiled message. The adapter
rebuilds the canonical payout from the existing instruction builder, rejects any
changed message, decodes the signed wire and returns exactly the 64-byte
distributor Ed25519 signature. It re-verifies the live wallet and a pinned,
Owner-owned restrictive policy on every call. It never calls `signMessage`,
`signAndSendTransaction`, key export or wallet/policy mutation.

At that historical point the funded distributor was unchanged and the proposed
replacement Privy address had not been approved or pinned, so
`getFaucetPayoutSigner()` returned `null` and every claim path stayed at
`distribution-not-activated`. H3D-3G removed that replacement address, the
`privy-signer.md` runbook, the policy export and the mock-provider tests; see the
[current Dev3 keypair-signer runbook](devnet-keypair-signer.md).

## H3D-3G — Simplified Devnet keypair signer (distribution still disabled)

The Dev3 faucet now uses a single server-managed Devnet keypair instead of a
Privy policy/quorum server wallet. The original, already-funded distributor
`fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN` is restored as the single pinned
address in `amounts.mts`; the replacement Privy wallet address and its approval
constant were removed. Privy user authentication and associated-wallet checks
are untouched.

`lib/debro-direct/faucet/devnet-keypair-signer.mts` implements
`FaucetPayoutSigner`, guarded to `VERCEL_ENV=preview` and
`VERCEL_GIT_COMMIT_REF=dev3`. It decodes the one server-only secret
`DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64` (base64 Solana CLI keypair JSON),
derives its public address, requires it to match the pinned distributor, and
signs only the message returned by the existing
`validateFaucetSigningRequest()`. It returns exactly the 64-byte Ed25519
signature; there is no broadcast, key export, Privy policy or quorum. The secret
is never placed in `NEXT_PUBLIC_*`, logs, API responses, GitHub or source.

All existing faucet behavior is preserved: fixed 2 dSTOCK + 20 dUSDC amounts,
per-wallet and per-user limits, 1,000 lifetime claims, atomic Neon reservation,
journaling before send, finalized reconciliation and canonical transaction
validation. The public faucet stays disabled until a separately authorized
Devnet canary: signer provisioning is not activation, and the enabled/Owner/DB
gates still fail closed. No key was accessed, no secret configured, no
transaction sent and no funds moved by this change.

See [`devnet-keypair-signer.md`](devnet-keypair-signer.md) for the one required
Vercel secret and its exact scope. Offline tests live in
`tests/debro-direct-faucet-devnet-keypair-signer.test.mts`.

## H3D-3H — First-send uncertainty and safe Devnet recovery

A prepared payout whose send never returned a confirmed signature stays
`prepared` with a null `submitted_at`. That alone is **not** evidence of
success or failure. Operators now get one structured, non-sensitive server log
line per uncertain outcome:

`{"event":"debro_direct_faucet_payout_diagnostic","stage":"submit"|"reconcile"|"prepare","code":...}`

The closed codes are `rpc-timeout`, `blockhash-expired`, `preflight-rejected`,
`send-rejected`, `signature-unknown` and `unknown-outcome`. They carry only the
public signature, blockhash and block heights; never a key, token, signed byte,
Privy id, wallet, SQL detail or RPC URL. The same safe code is returned as
`diagnostic` on a pending claim response so a status check is actionable
without log access.

Recovery only finalizes an undeliverable attempt after Devnet itself proves it:
no finalized transaction for the recorded signature, an explicit single `null`
from signature-history search (any other or malformed response is inconclusive),
**and** finalized block-height plus `isBlockhashValid` evidence that the
recorded blockhash has expired. `lastValidBlockHeight` is inclusive, so expiry
requires height **greater than** that value; preparation and submission keep
the confirmed commitment, while definitive recovery uses finalized evidence to
match `getTransaction`. The existing CAS then writes the attempt and claim as
`failed`; a fresh claim may reserve only after that durable finalization. While
the blockhash is still live, or any cluster record exists, the claim stays
pending and reports `signature-unknown` / `unknown-outcome`. No expired wire is
ever rebroadcast and no second payout is prepared while the prior signature
could land.

For the first canary claim held in `pending`, deploy this change to the
isolated `dev3` Preview and issue a `status` claim request. Successful recovery
can return `state: "failed"` directly: the `blockhash-expired` diagnostic is
emitted as a server-side structured log line and is not necessarily included in
the terminal API response. A pending `signature-unknown` diagnostic means the
recorded lifetime is still live: wait for expiry, then recheck. Do not delete
journal rows, reset the claim, reuse the old signature or move funds manually.

## H3D-3I — Trade review simulation diagnostics

A prepared review is bound to the blockhash captured when it was created. A
later `authorize` or `submit` re-simulates that exact stored wire with
`replaceRecentBlockhash: false`; once the blockhash has passed
`lastValidBlockHeight` (inclusive) Devnet answers `BlockhashNotFound`, and the
review can never be signed or submitted.

`lib/debro-direct/trading-chain.mts` now classifies simulation failures into
`blockhash-expired` or `simulation-failed` and emits one structured server log
line per failure:

`{"event":"debro_direct_trade_simulation","stage":"prepare"|"authorize"|"submit","code":...,"blockhash":...,"lastValidBlockHeight":...,"observedBlockHeight":...,"blockhashValid":...}`

Only fixed codes and public block identifiers/heights are logged; no unsigned
or signed bytes, wallets, Privy tokens, RPC URLs, SQL details or raw errors.
When expiry is proven, the owned prepared/signing row is discarded durably and
the API returns the existing user-readable `review-unavailable` state ("This
review is no longer available. Check its status and prepare a fresh review if
needed."). A fresh review can then be reserved. Non-expiry program errors keep
the row pending/prepared and fail closed with `simulation-failed`; no raw
program error is returned to the browser.

## H3D-3J — Devnet faucet payout reliability

Investigation of the 11:34–11:38 UTC incident showed no defect in the payout
wire: the `createIdempotent` ATA data (`01`), account roles, fixed transfer
amounts, signature and Kit 5 → Kit 8 message codec are byte-exact, and the
signed wire is never altered between simulation and send. The distributor has
ample SOL and both source ATAs are funded (read-only Devnet check).

The failure is an RPC-lifecycle problem:

* A claim made roughly 40 sequential Devnet requests, including duplicate
  inventory/ATA reads and repeated genesis and blockhash-lifetime checks. A
  repeated read-only reproduction against the public Devnet endpoint returned
  `{"code":429,"message":"Connection rate limits exceeded"}`.
* Kit 8 cannot format an unmapped JSON-RPC code and throws a plain `TypeError`
  for `429`, so preflight collapsed it to a misleading reason. An HTTP-level
  429 is a `SolanaError(RPC__TRANSPORT_HTTP_ERROR)` that the old classifier
  reported as `send-rejected` — even when the failure was a pre-send
  `getBlockHeight`/`isBlockhashValid` read and no signed wire was sent. The
  resulting delay aged the deliberately non-refreshed blockhash, so safe
  reconciliation eventually reported `blockhash-expired`.

Changes in this slice:

* `rpc-transport.mts` mirrors Kit's bigint wire semantics and converts only a
  numeric JSON-RPC `429` into a closed typed error before Kit can mask it. No
  payload, URL, header or raw error text is captured.
* `payout-diagnostics.mts` adds closed codes `rpc-rate-limited`, `rpc-error`,
  `rpc-precheck-failed` and `context-slot-rejected`, plus an allowlisted numeric
  `rpcErrorCode` in the structured log line. All other fields stay fixed codes
  or public identifiers.
* `submitFaucetPayoutAttemptDetailed` separates pre-send checks from the actual
  send, so a rate-limited precheck is never called a send rejection. It no
  longer passes the simulation context slot as `minContextSlot` on `sendTransaction`:
  authoritative height/validity evidence already proves freshness, while a
  load-balanced RPC node behind that slot could reject a valid signed wire with
  `-32016`.
* Payout preflight reuses the account observations already read by inventory,
  and redundant post-simulation genesis/lifetime reads were removed. This
  cuts roughly a dozen requests per claim without weakening the durable CAS,
  pre-send freshness check or finalized reconciliation.
* Pending claims now perform up to eight bounded, read-only status rechecks so
  users are not left clicking for minutes. Status requests never broadcast, and
  a definitively failed claim is still retryable with a fresh key without
  consuming the successful-claim cooldown.

The `solana-dev` skill informed these decisions: its transaction lifecycle
guidance requires simulation and authoritative confirmation, its blockhash
lifetime warnings explain why extra slow calls age the journaled wire, and its
W011 rule requires validating RPC responses and classifying errors without
interpolating raw provider data into logs. No blind retry, no timeout increase,
no Mainnet activity and no rebroadcast of an ambiguous signed payout was added.

## H3D-3K — Fixed 0.05 SOL added to every new claim

Every **new** eligible claim now distributes exactly **2 dSTOCK, 20 dUSDC and
0.05 Devnet SOL (50,000,000 lamports)** in one finalized legacy transaction.
`FAUCET_SOL_LAMPORTS` in `amounts.mts` is the single authoritative native amount;
the fixed token amounts, distributor pin, cooldowns, quotas, idempotency and
Owner gates are unchanged. The recipient may have zero SOL and no ATAs: the
pinned distributor remains fee payer, creates missing ATAs at its own expense
and sends the native transfer as the final instruction of the canonical message.

The signer validator rebuilds the same instruction set, requires the fixed
`solAmount` to equal the constant and rejects any changed native amount or
destination byte-exactly. Preflight and the SOL floor reserve the payout, fee,
RPC-priced ATA rent and a future-fee reserve; an underfunded distributor fails
closed. Final reconciliation additionally proves the exact native balance
delta: the recipient gains exactly 50,000,000 lamports, the distributor loses
the fee, 50,000,000 lamports and any ATA rent, and no unrelated account changes.
A failed transaction must show full rollback, including no delivered SOL.

**Historical compatibility:** no database migration was added. The public
status response, demo-token panel and English catalog display all three fixed
amounts, including "0.05 SOL". Old claims predating this change have token-only
wires, so `verifyFinalizedTransaction` detects from the already signature- and
hash-authenticated wire whether it contains the canonical native transfer and
reconstructs the expected message with or without that final instruction. This
keeps historical reconciliation byte-exact without updating or deleting DB
rows, adding a nullable amount column, or sending retroactive SOL. Attempts
created by the current code always contain the native leg. No live Devnet
transaction, signing-key access, secret configuration or fund movement was part
of this change.
