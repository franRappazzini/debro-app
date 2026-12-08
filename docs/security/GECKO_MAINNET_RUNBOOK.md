# Private gecko-mainnet testing — current operating policy

Persistent private Mainnet testing replaced historical D4-A campaign restrictions. The runtime uses a single trading switch. This document governs existing user-authorized testing; it is not a staging/production release or an authorization for agents to trade.

## Policy and access

- Permit repeated supported buys/sells by any authenticated tester in the isolated Privy app, using the actual selected server-verified associated Solana wallet. No fixed DID, wallet, acquisition history, amount, campaign volume/count or activation window.
- Restrict access independently of app login through Vercel protection (or an explicitly approved equivalent), covering branch alias, generated deployment URLs and financial APIs. No public share or bypass links. Verify actual protection before enabling or when changing the access boundary; an environment attestation alone is not proof.
- Manual receipt of SOL and Circle native USDC on Solana Mainnet is available in the protected Preview for the currently selected wallet after server verification of the Privy association. The tester sends from their own wallet or exchange and can explicitly refresh portfolio balances. A balance refresh is a wallet snapshot, not a deposit receipt. No app-initiated transfers, signing, on-ramp or sponsorship are authorized by this flow.
- Preserve available funds, reservations, exact consent/signature, enforceable net floor and authorized costs, network/mint/expiry evidence, idempotency, session/wallet isolation and independent finalized reconciliation. Unsupported/unverifiable effects fail closed; use reasonable unsigned fallback.
- Agents may implement, test safely and integrate ordinary code under AGENTS.md. Agents never sign, submit, fund or move Mainnet funds. The app submits the exact user-signed authorized operation. New financial capabilities, secret/access changes and staging/production releases remain manual Owner decisions.

## Current runtime configuration

Use the isolated existing Vercel Preview project configuration, Privy app, Neon database and provider credentials. Do not recreate infrastructure, copy production credentials, expose secrets or reset financial records. Check actual runtime and deployment when diagnosing configuration.

| Setting | Purpose |
| --- | --- |
| VERCEL_ENV / VERCEL_GIT_COMMIT_REF | Vercel-managed preview / gecko-mainnet |
| NEXT_PUBLIC_DEBRO_CANARY | true on this branch |
| DEBRO_ENVIRONMENT / DEBRO_CANARY_NETWORK | gecko-mainnet / mainnet |
| NEXT_PUBLIC_PRIVY_APP_ID / NEXT_PUBLIC_PRIVY_CLIENT_ID | isolated Privy app/client |
| DEBRO_CANARY_PRIVY_APP_ID / DEBRO_CANARY_PRIVY_APP_SECRET | matching isolated server verifier |
| DEBRO_CANARY_RPC_URL / DEBRO_CANARY_DATABASE_URL | dedicated verified Mainnet RPC and enrolled TLS database |
| DEBRO_CANARY_JUPITER_API_KEY / DEBRO_CANARY_COINGECKO_API_KEY | dedicated server-only provider credentials |
| DEBRO_AUDIT_CONTEXT / DEBRO_CANARY_AUDIT_ACCESS | gecko-mainnet / protected-owner-only under approved access protection and exception |
| DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE | provisioned provider request capacity, not a trading quota |
| DEBRO_MAINNET_TRADING_ENABLED | true for approved private trading; false or unset disables new trading |

Legacy D4-A identity pins, campaign IDs/timestamps, SHA pins, READ_ONLY and individual ENABLE_ capability flags are historical, not prerequisites for the current runtime. Do not reintroduce them. Existing historical data and approvals remain intact. Verify schema/enrollment/grants before using the existing database; migrations affecting real data require Owner approval.

## Deploy, validate and recover

Vercel automatically builds commits integrated into gecko-mainnet as Preview. Preserve existing branch allowlist and ignored-build behavior without SHA pins. Do not change other environments. Confirm alias maps to the expected READY deployment and protection remains intact. The scoped [Privy exception](PRIVY_DEVELOPMENT_EXCEPTION.md) must not be extended or weakened.

Use normal login and selected wallet. Review an actual fresh order, explicitly sign with the user's own wallet, then check status, finalized receipt, portfolio and settled reservation. Exercise another login/wallet and isolation where available. Agents use unsigned diagnostics, fixtures and disposable databases; do not interpret those as actual execution.

For access failure, unauthorized effects or incorrect settlement, the Owner can set DEBRO_MAINNET_TRADING_ENABLED=false and redeploy. Retain balances and recovery; ensure superseded enabled deployments cannot accept new orders (deployment environment snapshots are immutable). Restrict access or revoke dedicated credentials when necessary under Owner authority. Previously submitted transactions may still land; preserve holds and reconcile. Never reset live records or reinterpret old approvals to clear a blocker.

## Historical reference

The [previous D4-A runbook](https://github.com/franRappazzini/debro-app/blob/e3c376f144195f121a0acf9bf1c2cdb2bbe92a82/docs/security/GECKO_MAINNET_RUNBOOK.md) retains setup SQL, schema/grant evidence, migration 0008 provenance and old campaign history. Consult only for historical recovery or concrete infrastructure needs.
