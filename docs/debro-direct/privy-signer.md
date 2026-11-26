# DeBro Direct — Privy server-wallet faucet signer (H3D-3F)

Status: **signer implemented; replacement distributor address Owner-approved and source-pinned; faucet disabled.** The Human Owner created the Privy wallet and authorization quorums independently. This code-only PR does not create or attach any Privy policy, install secrets, fund wallets, sign, transfer, or activate distribution.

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
`buildExpectedPrivyFaucetPolicy()`.

Privy's documented evaluation model (policy overview and the Privy policy-engine
blog post) is:

- A policy **defaults to DENY**: if no rule resolves for an RPC method, the
  request is denied. Methods with no rule must not be used.
- **DENY takes precedence over ALLOW.** A matching DENY wins even if an ALLOW
  rule also matches.
- For Solana, **every instruction** in the transaction must resolve to ALLOW.

Consequently the policy deliberately contains **no wildcard `*` DENY rule**. A
wildcard DENY would match every request, override the legitimate `signTransaction`
ALLOW rules and block all payouts. Deny-by-default is preserved by omission: any
method or instruction with no ALLOW rule is denied.

The resulting rule set is:

- `DENY` `signMessage` and `signAndSendTransaction` (explicit hard stops).
- `DENY` `exportPrivateKey` and `exportSeedPhrase` (empty conditions, per Privy's
  key-export rule convention).
- `ALLOW` `signTransaction` instructions whose `programId` is the Associated
  Token Account program. This is the only field the current
  `solana_program_instruction` source exposes; it cannot constrain which ATA is
  created, its owner, its mint or the payer. See "Remaining risks" below.
- Two separately correlated `ALLOW` `signTransaction` rules for SPL Token
  `TransferChecked`: one binds dSTOCK's mint **and** `2000000` atoms **and** the
  dSTOCK source ATA **and** the distributor authority; the other does the same
  for dUSDC and `20000000` atoms. A swapped mint/amount/source combination does
  not match either rule. Combined `in` lists were removed because they allowed
  cross-token combinations.
- No System Program rule is present, so a top-level SOL transfer resolves to
  DENY. `signRawMessageBytes` and `signTransactionBytes` are intentionally absent:
  they are valid schema methods but apply only to Tron and Sui, not to Solana.

The policy is owned by an Owner-controlled key quorum. The application
authorization key is registered as an **additional signer** (indirectly, via a
dedicated signer key quorum) with this policy. Signers cannot update policies,
owners or signers, or export the wallet; only the Owner quorum can.

### Enforcement boundary

| Condition | Privy | DeBro validator | Limitation / note |
| --- | --- | --- | --- |
| Only `signTransaction`, no broadcast | Yes (method rules + default DENY) | Yes (only API called) | `signAndSendTransaction` explicitly denied |
| No arbitrary message signing / key export | Yes | Yes | Method-level restrictions |
| Allowed programs (SPL Token + ATA) | Yes, per instruction | Yes | System program has no ALLOW rule |
| Exact mints and fixed amounts | Yes, per instruction in two correlated rules | Exact, whole transaction | Privy still cannot bind a destination or count instructions |
| Approved distributor token accounts | Yes, per instruction (`source` eq) | Exact ATA derivation | Privy's source list is static |
| Canonical recipient ATAs | No | Yes | Recipient varies per claim; cannot be pinned in a policy |
| Exactly two transfers / no extra instructions | **No** | Yes | Privy evaluates each instruction independently; repeated permitted instructions can still pass |
| No authority changes | Partly (only `TransferChecked` allowed) | Yes | DeBro byte compare rejects any other token instruction |
| No SOL transfers | Yes (no System ALLOW rule) | Yes | ATA creation's internal CPI is not a top-level instruction |
| Exactly one signer, distributor is fee payer | No | Yes | Whole-transaction header check |
| Unchanged compiled message / blockhash | No | Yes | Byte-for-byte comparison plus Ed25519 verification |
| Devnet context | No | Yes | Pinned genesis hash, `solana:devnet` config, Vercel preview `dev3` gate |
| Cumulative spend / claim budget | **No** | Yes (durable claim policy) | See "Remaining risks" below |

**Fail-closed conclusion:** Privy restricts the *method* and evaluates
*per-instruction* token conditions; it cannot enforce the whole-transaction
invariants DeBro requires (exact instruction count, destination/ATA derivation,
single signer, unchanged message, cumulative budget). Those are enforced by
DeBro's byte-exact validator and durable claim policy. There is no unrestricted
signing fallback: if the adapter cannot prove the compiled message and live
policy are unchanged, it throws and the existing pipeline returns
`signing-failed` without journaling or sending.

### Remaining risks

- **Compromised runtime authorization credentials.** If the server-held P-256
  authorization key is stolen, an attacker can submit `signTransaction` requests
  that satisfy the per-instruction policy (for example, many individually valid
  `TransferChecked` instructions, or ATA-program instructions with arbitrary
  accounts). Privy will enforce only the policy, not DeBro's whole-transaction
  intent. Mitigations: the additional-signer/quorum ownership split, short
  `request_expiry`, deterministic idempotency keys, byte-exact DeBro validation,
  journal-before-send, the 1,000-claim durable budget and the documented
  kill switch (disable the flag and revoke the runtime signing permission).
- **No provider-enforced cumulative claim budget.** Privy's stateful `reference`
  aggregations are documented as Ethereum-only; there is no Solana aggregation
  that caps total spend. The 1,000 lifetime claims and per-wallet/per-user limits
  exist only in DeBro's atomic Neon reservation. Repeated signed-but-never-sent
  transactions are not capped by Privy.
- **ATA-program ALLOW is broad.** The installed policy schema exposes only
  `programId` for `solana_program_instruction`, so Privy cannot verify that the
  ATA program instruction creates the canonical recipient ATA with the approved
  mint/owner or that the distributor is the payer. DeBro's byte-exact validator
  is the effective control.
- **Policy shape is pinned by deep equality.** If Privy adds or normalizes rule
  fields, verification fails closed (availability risk, not a safety bypass).

Mock and local policy-model tests prove only our adapter logic and our reading
of the documented model. They are **not proof of live provider-policy
enforcement** and are not evidence that a Privy policy is configured or
enforced. Live verification requires the Owner's isolated Devnet environment and
a bounded canary.

## 5. Distributor address migration

The existing funded distributor `fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN`
is preserved as `LEGACY_DISTRIBUTOR_ADDRESS`; its balances and keys are untouched.
The Human Owner approved the new Privy Server Wallet
`Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv` (Privy wallet ID
`q4sityjyz8hke0qixgxl82ph`). Its address is now pinned in **both**
`OWNER_APPROVED_PRIVY_DISTRIBUTOR_ADDRESS` and the single authoritative
`FAUCET_DISTRIBUTOR_ADDRESS` constant. This is a source-level identity change,
**not** permission to sign or distribute: absent valid runtime credentials, an
installed exact policy, the sole wallet policy attachment, and the explicit
`DEBRO_DIRECT_FAUCET_ENABLED` + Owner-approval gates, the faucet remains disabled.
The environment `DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS` also needs to match
the new pinned address before any later, separately authorized activation.

## 6. Offline policy export (safe; no external actions)

From the repository root using the project’s Node 26 toolchain and installed
dependencies:

```sh
node scripts/export-dev3-faucet-privy-policy.mjs > /tmp/debro-dev3-faucet-privy-policy.json
```

The script calls the existing `buildExpectedPrivyFaucetPolicy()` and emits one
JSON **provisioning specification**, not an installed Privy resource or a
credential. Its `owner_id` is pinned to the Human Owner's key quorum; its SPL
source ATAs are derived from the approved distributor and the fixed demo-token
mints. It refuses to run if the source-pinned distributor no longer matches the
Owner-approved address. No network calls, Privy SDK clients or private keys are
used. The policy name is `debro-direct-faucet-devnet-sign-only`.

The provisioning specification must be checked against the **current exact
Privy policy creation schema** before any Owner-authorized creation. It includes
no server-assigned policy ID, no rule IDs and no assertion that a live policy
has been installed. Privy's stored canonical policy must match the
`verifyExpectedPrivyPolicy()` comparison, including rule order.

## 7. Owner-only provisioning sequence (not performed by this PR)

Identities the Human Owner supplied:

| Item | Identifier |
| --- | --- |
| New Solana Devnet wallet | `Cf5pS7DwXu3y5nzZP6LcmuVZA8uUd1Pvi61Fan9oMvwv` |
| Privy wallet ID | `q4sityjyz8hke0qixgxl82ph` |
| Owner quorum ID (1-of-1) | `n606kib2fyf8wjjk17zkfq0s` |
| Runtime signer quorum ID (1-of-1) | `mqajyikzdw7cv79udmsn2a0k` |

1. **Inspect the policy export** and independently verify the on-chain
   network/mints and new distributor source ATAs. Use the isolated Dev3 Privy
   application; do not import the legacy distributor private key.
2. **Create the restrictive Solana policy** only after the Owner verifies its
   API schema and exact rules. Set its owner to the existing Owner quorum
   `n606kib2fyf8wjjk17zkfq0s`. Record its new policy ID out of band; never
   invent a policy ID or substitute another policy.
3. **Attach the policy as the wallet's sole policy ID**, and attach the
   existing runtime quorum `mqajyikzdw7cv79udmsn2a0k` as an additional
   signer **with that policy as its override policy**, never as the Owner and
   never without the restriction. Check the live wallet/policy snapshots
   against `verifySigningSetup()` before attempting signatures.
4. **Provision only server-side secrets** in Vercel Preview for Git branch
   `dev3`: use the exact eight `DEBRO_DIRECT_FAUCET_PRIVY_*` fields in
   `.env.example`. Supply the runtime P-256 private key as base64 PKCS#8,
   never the Owner key, user JWT, Solana key, or a public key.
   Update the existing Dev3-scoped
   `DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS` to the newly pinned address.
   Neither this documentation nor this PR changes Vercel configuration.
5. **Before funding**, verify the actual provider-policy behavior with
   approved sign-only requests: one valid payout transaction that Privy signs
   but does not broadcast; denied attempts for invalid mints, amounts,
   sources, unsupported methods, and unwanted programs. Do not infer provider
   enforcement from mocks. The Dev3 faucet activation flags must stay off.
6. **After an additional explicit Owner funding authorization**, transfer
   only a small bounded quantity of fictional Devnet dSTOCK/dUSDC plus the
   minimum required Devnet SOL to the new wallet's associated token accounts.
   The previously funded wallet and mint authority are not signing providers.
   Validate Devnet genesis, balances and ATAs on chain.
7. **Canary requires separate Owner approval**. Re-run CI and deployment checks,
   activate only isolated Dev3, test one real bounded claim, and reconcile its
   finalized on-chain signature and Neon journal before public access.
   Existing 24h per-wallet cooldown and global 1,000-claim cap remain intact.

The faucet must remain OFF through steps 1–6. An address pin is not an
activation decision. Disable every enabled deployment and revoke runtime
signing authorization to stop distribution while preserving journal state.

