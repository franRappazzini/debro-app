# Dev3 faucet — simplified Devnet keypair signer

This is an isolated hackathon Devnet demo using fictional tokens. It is **not**
a production wallet system. The previous Privy policy/quorum server-wallet path
has been removed from the faucet signing flow. Privy **user authentication and
wallet association are unchanged** and are still verified on every claim.

## What the signer does

`lib/debro-direct/faucet/devnet-keypair-signer.mts` implements the existing
`FaucetPayoutSigner` interface:

1. It only exists in a **Vercel Preview deployment of branch `dev3`**
   (`VERCEL_ENV === "preview"` and `VERCEL_GIT_COMMIT_REF === "dev3"`).
   Development, staging, `main`, Mainnet and any other branch always get `null`.
2. It reads **one** server-only environment variable,
   `DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64`, containing the base64-encoded
   Solana CLI keypair JSON (a 64-integer array: 32-byte seed followed by 32-byte
   public key).
3. It decodes locally, derives the public key from the seed, requires the
   embedded public half to agree with the derived key, and requires the derived
   address to equal the pinned distributor
   `fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN`. A mismatch or malformed value
   fails closed with a reason code; no secret bytes are ever returned, logged or
   included in an error.
4. It calls the existing `validateFaucetSigningRequest()` before signing. That
   validator recompiles the canonical payout from the reviewed instruction
   builder and fixed amounts (2 dSTOCK + 20 dUSDC), rejects any changed message,
   mint, amount, source, destination, signer, fee payer, blockhash or lifetime,
   and returns the exact message bytes.
5. It signs those validated bytes with Node's Ed25519 `sign()`, verifies the
   64-byte signature against the pinned distributor key, and returns only that
   signature to the existing transaction pipeline. It never broadcasts, never
   exports a key, and never calls a Privy policy/quorum API.

The private key never enters source control, `NEXT_PUBLIC_*`, logs, GitHub or an
API response. The key handle is an opaque Node `KeyObject` held inside a frozen
signer closure. The raw base64 value is never copied into another variable that
is returned or serialized.

## What is unchanged

- 2 dSTOCK + 20 dUSDC per claim; per-wallet and per-user limits, 24h cooldown and
  the lifetime 1,000-claim global cap.
- Atomic Neon reservation, journaling before broadcast, confirmation/reconciliation
  with finalized Devnet evidence, and canonical transaction validation.
- Devnet-only operation: genesis hash checks on preparation, simulation and send;
  Mainnet is never enabled.
- Privy session verification and associated-wallet checks for user access.
- The public faucet remains disabled until an explicitly authorized Devnet
  canary. Creating a signer is **provisioning, not activation**: the separate
  `DEBRO_DIRECT_FAUCET_ENABLED`, `DEBRO_DIRECT_FAUCET_OWNER_APPROVED`,
  distributor-address and database gates must all pass before any claim.

## One required Vercel secret

No code change or PR contains key material. The Human Owner performs this step
in the isolated `dev3` Vercel Preview project, from a controlled session.

| Setting | Value |
| --- | --- |
| Name | `DEBRO_DIRECT_FAUCET_DEVNET_KEYPAIR_B64` |
| Scope | **Preview only**, restricted to Git branch `dev3` where branch-scoped variables are supported |
| Value | Base64 text of the Solana CLI keypair JSON file for the already-funded distributor `fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN` |
| Server-only | Yes. Never add a `NEXT_PUBLIC_` prefix. |

Procedure:

1. Use the existing Owner-controlled keypair file for the pinned distributor.
   Do not generate a new distributor, do not move funds and do not import a mint
   or upgrade authority key.
2. Base64-encode that JSON file in the controlled session and place the resulting
   single line directly into the Vercel variable value. Do not paste it into
   GitHub, a PR, a chat message, a log or a committed `.env` file. Do not run a
   command whose output is captured by CI while encoding it.
3. Confirm the existing `DEBRO_DIRECT_FAUCET_DISTRIBUTOR_ADDRESS` in the same
   environment equals `fauHuPyafGvU9ghA1Gj94GFGePQmkBERg4ri26TTwAN`, and leave
   `DEBRO_DIRECT_FAUCET_ENABLED=0` until a separate, explicitly authorized
   canary decision.
4. Redeploy the `dev3` Preview. Verify through the public status endpoint that
   `available: false` is still reported and that no endpoint exposes the secret.

If the value is missing, malformed, encoded from a different wallet, or present
in any non-`dev3` / non-Preview environment, `getFaucetPayoutSigner()` returns
`null` and every claim path stays at `distribution-not-activated`.

## Verification performed in this change

`tests/debro-direct-faucet-devnet-keypair-signer.test.mts` covers synthetic
keypairs (valid, malformed, wrong public half, wrong wallet), a modified message,
wrong distributor, missing environment variables, every non-`dev3`/non-Preview
context, signing failures, and acceptance of the returned signature by the
existing payout preparation pipeline. No real key or RPC call is used.

## Explicitly excluded

No private key was accessed, no Vercel secret was configured, no transaction was
sent, no funds were moved and the faucet was not enabled. Staging, production,
Mainnet and real-asset behavior are out of scope.
