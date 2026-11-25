# DeBro Direct — SDK + Privy integration foundation (H3B)

Isolated, Devnet-only proof of concept on `dev3`. It does **not** change the normal
brokerage app, Jupiter integration, authentication, sessions, Mainnet configuration
or the Solana program. No transaction is signed silently, broadcast or confirmed by
application code.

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
  `{ signedTransaction: Uint8Array }`. The SDK README's `wallet.signTransaction`,
  `sendSignedTransaction` and `confirmTransaction` calls are pseudocode and were
  **not** used.
- Devnet context is checked in four places: Privy config
  (`externalWallets.solana.chain = "solana:devnet"`, preserved unchanged), each
  candidate wallet's `standardWallet.chains`, the explicit
  `chain: "solana:devnet"` passed to `signTransaction`, and the RPC genesis hash
  before any server read. `config.solana.rpcs["solana:devnet"]` supplies the
  required Kit 5 `rpc` and `rpcSubscriptions` clients; without it Privy throws
  `No RPC configuration found for chain solana:devnet`.
- The adapter verifies `wallet.address === prepared.feePayer` exactly before
  signing. Rejections and unsupported networks produce explicit statuses.
- Official docs note that some sign-only WalletConnect wallets return a raw
  64-byte Ed25519 signature rather than a signed wire transaction. The pure
  `inspectSignedWire` helper classifies that as `unsupported-wallet` instead of
  treating it as broadcastable. A structurally accepted v0 response must preserve
  the compiled message bytes and contain exactly one non-zero signature slot.
  **This is structural only:** `inspectSignedWire` does not perform Ed25519
  verification and always reports `cryptographicallyVerified: false`. The result
  is labelled `structurally-valid-unverified`, never "verified signature".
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
signing and RPC, verifies the unverified result is shown, and confirms that a
response resolving after unmount changes nothing and never requests a signature.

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

- No transaction is broadcast or confirmed. Response shape is checked
  structurally; the Ed25519 signature is **not** cryptographically verified. A
  later phase must use a maintained Ed25519 verifier against the fee-payer public
  key and exact message before any send decision.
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
  **25 claims globally** (50 dSTOCK and 500 dUSDC — within the verified supply).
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
- Every claim path terminates at `distribution-not-activated`: there is no key
  import, instruction builder, signer, sender, simulator or airdrop call anywhere
  in the faucet code. Even setting all environment flags still returns
  `claim-store-unavailable`.

### Required environment variables (names only)

`DEBRO_DIRECT_FAUCET_ENABLED`, `DEBRO_DIRECT_FAUCET_OWNER_APPROVED`,
`DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS`, `DEBRO_DIRECT_FAUCET_DISTRIBUTOR_KEY`,
`DEBRO_DIRECT_FAUCET_COOLDOWN_MS`.

The private key variable name is documented for the Owner but is **never read**
by this code. See `.env.example` for disabled placeholders.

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
4. Set the five variables above in the isolated `dev3` Vercel environment only,
   including the exact owner-approval value, then redeploy.
5. Review the signed-transaction/key-handling implementation in a separate,
   explicitly authorized change. Until then this PR's activation gate remains in
   place and no token can move.

### H3C interface corrections

- Completed signing responses now show completed-signing text with the explicit
  "NOT cryptographically verified" disclaimer instead of "Awaiting your wallet
  signature".
- The prepared-details label is "Maker State PDA"; the market card keeps
  "Market PDA".
- The duplicate future-faucet note was removed from the balances panel.
