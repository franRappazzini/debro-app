# gecko-mainnet testing — current operating policy

Persistent Mainnet MVP testing replaced historical D4-A campaign restrictions. On 2026-12-08 the Owner intentionally disabled Vercel Deployment Protection and approved Privy-only application access for all authenticated users (#210). The runtime uses a single trading switch. This document governs existing user-authorized testing; it is not a staging/production release or an authorization for agents to trade.

## Policy and access

- Permit repeated supported buys/sells by any authenticated user in the isolated Privy app, using the actual selected server-verified associated Solana wallet. No fixed DID, wallet, acquisition history, amount, campaign volume/count or activation window.
- Vercel Authentication/password protection is not required for the approved MVP access model. The branch alias and generated URLs may be internet-reachable; Privy session verification and server-side wallet/operation authorization remain mandatory for protected resources and existing financial actions. No additional tester allowlist or device restriction. Do not treat a deployment response or legacy environment attestation as proof of access security. No public diagnostic proxy or anonymous access to protected data/actions.
- Provider-native funding is available in the Privy-authenticated Preview for the currently selected wallet after server verification of the Privy association. Both Deposit entry points open Privy's supported Solana funding modal for the exact selected Mainnet wallet. Privy owns the method chooser and the configured user experience. DeBro must not force a manual-only method or render a competing receive dialog. The methods and asset presented are limited to those enabled for the isolated Privy app (for example manual receipt, external wallet, exchange or card/on-ramp where configured); unavailable methods or assets are not promised. Enabling additional methods or funding assets is an Owner-only Privy Dashboard configuration action; the app does not change account-wide provider settings.
- Funding is user-initiated and provider-owned. DeBro does not sign funding transfers, initiate outgoing transfers, sponsor funding or implement fiat or bridge logic. Modal exit, cancellation or error is not proof of deposit or settlement. On exit, the app performs at most one bounded, session/wallet-scoped portfolio refresh through the existing verified RPC path, and only verified RPC evidence updates balances. Delayed funding remains pending or unconfirmed. Manual portfolio refresh remains available, and there is no funding-completion polling.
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
| DEBRO_AUDIT_CONTEXT / DEBRO_CANARY_AUDIT_ACCESS | Legacy audit context / access attestation; existing checker is unchanged. Its historical protected-owner-only name does not prove current independent protection. See dependency caveat below. |
| DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE | provisioned provider request capacity, not a trading quota |
| DEBRO_MAINNET_TRADING_ENABLED | true for approved user-initiated trading; false or unset disables new trading |

Legacy D4-A identity pins, campaign IDs/timestamps, SHA pins, READ_ONLY and individual ENABLE_ capability flags are historical, not prerequisites for the current runtime. Do not reintroduce them. Existing historical data and approvals remain intact. Verify schema/enrollment/grants before using the existing database; migrations affecting real data require Owner approval.

## Deploy, validate and recover

Vercel automatically builds commits integrated into gecko-mainnet as Preview. Preserve existing branch allowlist and ignored-build behavior without SHA pins. Do not change other environments. Confirm alias maps to the expected READY deployment and verify actual application-level authentication and authorization. The scoped [Privy exception](PRIVY_DEVELOPMENT_EXCEPTION.md) and audit checker are unchanged; the known finding is deferred by the Owner, not resolved. This decision does not certify the internet-reachable environment as covered by the existing protected-only exception or authorize a new waiver, bypass or false attestation. Report an actual audit/build failure separately. Do not change provider or audit configuration in EDGAR work.

For #203 and subsequent EDGAR verification, the Owner explicitly authorizes a bounded read-only SEC smoke test from the existing Vercel server runtime without restoring Vercel Authentication. Use a non-public operator-controlled diagnostic; no anonymous or user-triggerable upstream proxy, no trading, no raw payloads or secrets. Record observed evidence. Dependency remediation and unrelated access work are not EDGAR acceptance prerequisites; existing required CI remains in force.

Use normal login and selected wallet. Review an actual fresh order, explicitly sign with the user's own wallet, then check status, finalized receipt, portfolio and settled reservation. Exercise another login/wallet and isolation where available. Agents use unsigned diagnostics, fixtures and disposable databases; do not interpret those as actual execution.

For funding, open both Deposit entry points from the account menu and the funds panel for the same selected verified wallet. Record the methods Privy actually presents and any expected method that is unavailable in the isolated dashboard configuration. Confirm which single configured asset the native manual screen presents (native SOL or native USDC); the provider flow does not add a DeBro asset selector, so a different default requires an Owner dashboard change. Confirm the native modal targets the selected Mainnet wallet and does not expose another session or wallet after an association change. Do not execute a real payment as routine code verification; actual provider UX evidence remains an Owner acceptance step.

For access failure, unauthorized effects or incorrect settlement, the Owner can set DEBRO_MAINNET_TRADING_ENABLED=false and redeploy. Retain balances and recovery; ensure superseded enabled deployments cannot accept new orders (deployment environment snapshots are immutable). Restrict access or revoke dedicated credentials when necessary under Owner authority. Previously submitted transactions may still land; preserve holds and reconcile. Never reset live records or reinterpret old approvals to clear a blocker.

## Historical reference

The [previous D4-A runbook](https://github.com/franRappazzini/debro-app/blob/e3c376f144195f121a0acf9bf1c2cdb2bbe92a82/docs/security/GECKO_MAINNET_RUNBOOK.md) retains setup SQL, schema/grant evidence, migration 0008 provenance and old campaign history. Consult only for historical recovery or concrete infrastructure needs.
