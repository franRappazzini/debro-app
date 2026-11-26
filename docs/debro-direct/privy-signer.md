# DeBro Direct — Privy server-wallet faucet signer (H3D-3F)

Status: **implemented, disabled, offline-verified only.** No Privy wallet, key,
policy, signature, transfer or deployment was created or activated by this work.

## 1. What changed

A server-only adapter now implements the existing `FaucetPayoutSigner` interface
using Privy's official server-side Solana transaction-signing API. It returns
exactly one 64-byte Ed25519 signature over the already validated compiled
message; DeBro still submits and reconciles the transaction itself.

| Module | Responsibility |
| --- | --- |
| `lib/debro-direct/faucet/privy-signer.mts` | Adapter; live wallet/policy verification; sign-only API call; response decoding |
| `lib/debro-direct/faucet/privy-request-validation.mts` | Byte-exact compiled-message validation, canonical wire construction, signature extraction |
| `lib/debro-direct/faucet/privy-policy.mts` | Reviewed, pinned policy document and live-policy comparison |
| `lib/debro-direct/faucet/privy-signer-config.mts` | Minimum server-only config parsing; no network access |
| `lib/debro-direct/faucet/server-config.mts` | Builds the adapter only when every static gate and Owner address pin is satisfied |

The existing reservation, journal-before-send, exactly-once submission,
uncertain-outcome handling and finalized reconciliation code is unchanged.

## 2. Exact installed SDK APIs used

Verified against the installed `@privy-io/node@0.42.0` type declarations and
source, not against documentation for another version:

- `new PrivyClient({ appId, appSecret })` from `@privy-io/node`.
- `client.wallets().get(walletId)` → `Wallet` (`address`, `chain_type`,
  `owner_id`, `policy_ids`, `additional_signers`, `exported_at`, `imported_at`,
  `archived_at`).
- `client.policies().get(policyId)` → `Policy` (`id`, `version`, `name`,
  `chain_type`, `owner_id`, `rules`).
- `client.wallets().solana().signTransaction(walletId, {
  transaction, authorization_context, idempotency_key, request_expiry })`
  → `SolanaSignTransactionRpcResponseData` = `{ encoding: 'base64',
  signed_transaction: string }`. The SDK's `SignTransactionInput` accepts a
  `Uint8Array` and base64-encodes it itself; only `signTransaction` is called.

The SDK's `@privy-io/node/solana-kit` bridge (`createSolanaKitSigner`) was
inspected but **not** used. Its `signTransactions` discards the returned wire
and yields only a signature map, which cannot prove that the provider kept the
compiled message byte-for-byte unchanged. `signMessage` and
`signAndSendTransaction` are never called. No user JWT is used as signing
authorization; the only signing credential is a server-held P-256 authorization
private key passed via `authorization_context`.

Wire compatibility: the compiled message is produced by the root `@solana/kit`
5.5.1 codec (`getCompiledTransactionMessageCodec`) exactly as in the existing
pipeline. The adapter sends a legacy wire `0x01 || 64 zero bytes || message`,
and decodes the response as the same legacy format. No Kit 8 type crosses this
boundary, and no dependency was upgraded.

## 3. Signing flow and message preservation

1. `validateFaucetSigningRequest()` rejects any request whose metadata or
   compiled message is not exactly what the existing
   `buildFaucetPayoutInstructions()` produces, then returns the canonical
   message bytes. This reuses the authoritative instruction builder; there is no
   second source of truth for amounts, mints, ATAs or permitted instructions.
2. Live wallet and policy state are re-read and compared with the pinned
   configuration on every signing call.
3. The canonical one-signature-slot wire is sent to Privy with a bounded
   `request_expiry` and a deterministic idempotency key.
4. The response must be strict base64, legacy format, exactly
   `1 + 64 + message.length` bytes, with one signature slot and the **identical**
   message bytes. Any other structure is rejected.
5. The signature is verified with Ed25519 against the pinned distributor public
   key and the original message before the 64 bytes are returned.

Result: Privy signs without broadcasting; DeBro journals and submits the exact
signed wire; the journal-before-send guarantee is preserved.

## 4. Policy design (what Privy enforces)

The Owner must create a `chain_type: 'solana'`, `version: '1.0'` policy in the
isolated `dev3` Privy app with the exact ordered rules produced by
`buildExpectedPrivyFaucetPolicy()`. In summary:

- `DENY` `signMessage`, `signAndSendTransaction`, `signTransactionBytes`,
  `signRawMessageBytes`.
- `DENY` `exportPrivateKey` and `exportSeedPhrase`.
- `ALLOW` `signTransaction` ATA-creation instructions from the Associated Token
  Account program only.
- `ALLOW` `signTransaction` SPL Token `TransferChecked` instructions with
  authority = distributor, mint ∈ {dSTOCK, dUSDC}, amount ∈ {2,000,000,
  20,000,000} atoms and source ∈ {the two pinned distributor ATAs}.
- `DENY` everything else (`*` catch-all). No System Program instruction is
  allowlisted, so arbitrary SOL transfers are denied.

The policy is owned by an Owner-controlled key quorum. The application
authorization key is registered as an **additional signer** (indirectly, via a
dedicated signer key quorum) with this policy. Signers cannot update policies,
owners or signers, or export the wallet; only the Owner quorum can.

### Enforcement boundary

| Condition | Privy | DeBro validator | Limitation / note |
| --- | --- | --- | --- |
| Only `signTransaction`, no broadcast | Yes (method rules) | Yes (only API called) | `signAndSendTransaction` explicitly denied |
| No arbitrary message signing / key export | Yes | Yes | Method-level restrictions |
| Allowed programs (SPL Token + ATA) | Yes, per instruction | Yes | System program not allowlisted |
| Exact mints and fixed amounts | Per instruction (`in` lists) | Exact, whole transaction | Privy cannot bind mint ↔ amount per transfer |
| Approved distributor token accounts | Per instruction (`source` list) | Exact ATA derivation | Privy list is static; DeBro derives sources |
| Canonical recipient ATAs | No | Yes | Recipient varies per claim; cannot be pinned in a policy |
| Exactly two transfers / no extra instructions | **No** | Yes | Privy evaluates each instruction independently; N permitted instructions still pass |
| No authority changes | Partly (only TransferChecked allowed) | Yes | DeBro byte compare rejects any other token instruction |
| No SOL transfers | Yes (no System ALLOW rule) | Yes | ATA creation's internal CPI is not a top-level instruction |
| Exactly one signer, distributor is fee payer | No | Yes | Whole-transaction header check |
| Unchanged compiled message / blockhash | No | Yes | Byte-for-byte comparison plus Ed25519 verification |
| Devnet context | No | Yes | Pinned genesis hash, `solana:devnet` config, Vercel preview `dev3` gate |
| Cumulative spend / claim budget | No | Yes (durable claim policy) | 1,000 lifetime claims is the budget control; repeated permitted signatures are not capped by Privy |

**Fail-closed conclusion:** Privy can restrict the *method* and evaluate
*per-instruction* token conditions, but it cannot enforce the whole-transaction
invariants DeBro requires (exact instruction count, amount↔mint↔destination
correlation, canonical ATA derivation, single signer, unchanged message,
cumulative budget). Those are enforced by DeBro's byte-exact validator and
durable claim policy. There is no unrestricted signing fallback: if the adapter
cannot prove the compiled message and live policy are unchanged, it throws and
the existing pipeline returns `signing-failed` without journaling or sending.

Mock tests only prove the adapter's logic. Mock verification is **not proof of
live provider-policy enforcement** and is not evidence that a Privy policy is
configured or enforced. Live verification requires the Owner's isolated Devnet
environment and a bounded canary.

## 5. Distributor address migration

The funded distributor `fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN` is
unchanged, untouched and not imported. The replacement address must be pinned in
`OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS` (currently `null`) **and** must equal
the single authoritative `FAUCET_DISTRIBUTOR_ADDRESS` constant used by every
validator, ATA derivation and test. Until the Owner approves and pins a new
address in reviewed code, `readPrivySignerConfig()` returns
`distributor-not-approved` and `getFaucetPayoutSigner()` returns `null`.

## 6. Operator provisioning (Owner only — none of this was done here)

1. In the isolated `dev3` Privy app, create a **new** Solana Devnet server
   wallet. Record its public address; do not import any existing key.
2. Create an Owner-controlled P-256 authorization key and key quorum; register
   it as the owner of both the wallet and the policy. Create a separate runtime
   authorization key and signer key quorum for the application. Never give the
   runtime key owner privileges.
3. Create the restrictive policy with the exact rules from
   `buildExpectedPrivyFaucetPolicy()` and assign the Owner quorum as its owner.
   Attach it to the wallet as its sole `policy_ids` entry and to the runtime
   signer quorum as its override policy.
4. Have the Human Owner approve the new public address and pin it in reviewed
   source (`OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS` and
   `FAUCET_DISTRIBUTOR_ADDRESS`).
5. Provision the eight server-only environment variables in `.env.example` in
   the isolated `dev3` Vercel Preview only. Never use user tokens or Mainnet.
6. Independently transfer existing dSTOCK/dUSDC to the new wallet's ATAs and
   fund it with Devnet SOL out of band. Verify balances and genesis hash.
7. Re-run this repository's full CI, then authorize a bounded Devnet canary;
   keep `DEBRO_DIRECT_FAUCET_ENABLED` off until then.

Stopping distribution remains the documented runbook in the main
`docs/debro-direct/README.md`: disable the flag on **all** enabled deployments
and revoke the runtime signing permission, while preserving the journal for
reconciliation.
