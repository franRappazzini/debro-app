# Private gecko-mainnet testing

## Current approved policy

The Owner has approved replacing the historical D4-A campaign with a persistent private Mainnet testing environment on `gecko-mainnet`.

- Permit repeated supported buys and sells from the actual authenticated tester's selected Solana wallet in the isolated Privy app. Do not pin a single Privy DID, wallet, acquisition history, trade notional, cumulative/daily volume, operation count or activation start/end time.
- This is not a public broker or staging/production authorization. Restrict access to the Owner's private test browser independently of Privy app login, including the custom branch alias, direct deployment URLs and financial APIs. No public share/bypass links. Use Vercel protection or a verified equivalent boundary; do not remove the fixed identity gate until private access is verified.
- Preserve verified session and selected-wallet association per request, user/wallet isolation, available balances and reservations, exact user consent and signature, quote/mint/blockhash/transaction expiry, minimum output, inspected fees and account effects, idempotency and independent finalized reconciliation. No agent signs or trades. Unsupported routes and unverifiable effects fail closed.
- Keep a manual read-only/disable control. Disable promptly for access failures, incorrect balance/settlement or unauthorized effects. Preserve unresolved holds and recovery. No recurring activation windows, per-trade Owner administration or manual redeploys for ordinary tests.
- Staging and main remain isolated and manually released. Do not enable unrelated deposit/withdrawal/funding capabilities by changing this policy.

## One-time transition

Historical D4-A identity, wallet, timestamp and campaign limits are not active requirements for persistent testing. Keep financial operations disabled until the new code passes the affected functional and identity-isolation tests, the Owner merges the financial-policy change, and private access is verified. The prior D4-A policy and journal evidence remain historical; do not rewrite or delete rows, release unresolved holds or reinterpret old approvals as new authorizations. Preserve recovery of old operations. No schema migration unless a concrete existing constraint requires it.

Reuse the existing transaction lifecycle and supported routers. Resolve selected wallet from the authenticated user's verified Privy association on the server; carry it through balance, portfolio, planning, signing, operation/status and recovery. A different login or wallet cannot read or act on another user's operations. Use the existing private Neon database and dedicated provider credentials. Verify current database enrollment, schema readiness and grants rather than recreating the database.

## Vercel deployment

Vercel automatically builds commits integrated into `gecko-mainnet` as Preview. The checked-in branch allowlist stays in place. The shared project's ignored build command must allow `gecko-mainnet` when VERCEL_ENV is preview without testing a pinned SHA; retain other branch behavior. Do not change production/staging settings or assign a production target. Verify the branch alias maps to the latest READY deployment.

Use private access protection and verify unauthenticated requests are denied to the branch alias and generated URLs before activation. Preserve the existing scoped dependency-audit attestation only when its protection conditions actually hold. Do not extend or weaken the dependency exception.

| Setting | Purpose |
| --- | --- |
| VERCEL_ENV / VERCEL_GIT_COMMIT_REF | Vercel-managed; require preview / gecko-mainnet |
| NEXT_PUBLIC_DEBRO_CANARY | true for this branch |
| DEBRO_ENVIRONMENT / DEBRO_CANARY_NETWORK | gecko-mainnet / mainnet |
| NEXT_PUBLIC_PRIVY_APP_ID / NEXT_PUBLIC_PRIVY_CLIENT_ID | isolated Privy app/client |
| DEBRO_CANARY_PRIVY_APP_ID / DEBRO_CANARY_PRIVY_APP_SECRET | matching isolated server verifier |
| DEBRO_CANARY_RPC_URL / DEBRO_CANARY_DATABASE_URL | dedicated Mainnet RPC and enrolled TLS database |
| DEBRO_CANARY_JUPITER_API_KEY / DEBRO_CANARY_COINGECKO_API_KEY | dedicated server-only provider credentials |
| DEBRO_AUDIT_CONTEXT / DEBRO_CANARY_AUDIT_ACCESS | gecko-mainnet / protected-owner-only, only after verifying private access |
| DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE | existing provider quota, not a trade-count limit |
| DEBRO_CANARY_READ_ONLY | true during transition; false for approved persistent testing |
| DEBRO_CANARY_ENABLE_BALANCES | true |
| DEBRO_CANARY_ENABLE_ORDERS / APPROVAL / RESERVATIONS / SIGNING / EXECUTION | false during transition; true for approved persistent testing (each uses the DEBRO_CANARY_ENABLE_ prefix) |
| DEBRO_CANARY_ENABLE_SIGNING_HARNESS / DEPOSITS / WITHDRAWALS | false unless separately implemented and approved |

After the new implementation, configure its explicit persistent testing policy if a selector is required. The legacy APPROVED_GECKO_MAINNET_SHA, DEBRO_CANARY_OWNER_ID, DEBRO_CANARY_WALLET, DEBRO_CANARY_AUTHORIZATION_FROM and DEBRO_CANARY_AUTHORIZATION_UNTIL must not be prerequisites for persistent testing. Do not expose or rotate dedicated credentials unnecessarily. Any obsolete settings may be removed or cleared once the new runtime is validated.

## Test and recover

Use normal login and selected wallet, review the actual fresh order, and explicitly sign in Privy. The app submits only the authorized transaction and reconciles finality. Check actual portfolio, finalized receipt and settled reservation. Repeat with another login/wallet, including isolation checks. No amount or time administration between trades.

If disabling is needed, set read-only and disable financial flags; keep balances and recovery available. Redeploy the current branch and ensure superseded enabled deployments cannot continue serving new orders; do not assume a new deployment changes old deployment environment snapshots. Restrict access or revoke the dedicated Jupiter credential when necessary. A previously submitted transaction can still land; preserve reconciliation.

## Historical evidence

The complete previous [D4-A runbook at the last integrated D4-R.4 commit](https://github.com/franRappazzini/debro-app/blob/e3c376f144195f121a0acf9bf1c2cdb2bbe92a82/docs/security/GECKO_MAINNET_RUNBOOK.md) retains setup SQL, schema/grant verification, migration 0008 provenance, recovery, prior limits and activation history. These remain useful evidence for the old operations and initial infrastructure, not active limits for the new persistent test policy.
