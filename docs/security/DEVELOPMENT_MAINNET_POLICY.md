# Development Mainnet financial policy review

**Decision pending.** The Development Mainnet financial prohibition in [Security Rules](SECURITY_RULES.md) remains in force. Review this proposal under [#338](https://github.com/franRappazzini/debro-app/issues/338). Record the Owner's decisions before preparing an enabling policy revision. Merging this review leaves financial switches off and supplies no approval for an order, signing request, dispatch, or deployment.

## Scope of the proposed authorization

The proposed scope is the first-party Development Preview and an exact approved revision. Only a human with an independently verified Development Privy session and the currently selected, server-verified associated Solana wallet could initiate an approved buy or sell. Use the existing user-initiated approval and signing flow and the existing Swap V2 managed or external-wallet path for each specifically approved wallet class. The selected wallet and its approval apply to the exact reviewed message. Keep the active environment, session, wallet, mints, raw atoms, expiry, minimum output, fees, slippage and spend evidence bound through signature validation, single dispatch and finalized reconciliation.

Funding or withdrawal activation, personal P&L, EDGAR ingestion, new custody, commissions and new execution providers are outside this proposal. The existing [gecko-mainnet policy](GECKO_MAINNET_RUNBOOK.md) remains specific to that deployment.

## Required Owner decisions

| Decision | Owner record | Runtime enforcement |
| --- | --- | --- |
| Access boundary and eligible human users | Pending | Validate the isolated Development session and apply the approved access scope before order admission. |
| Eligible wallet classes and overlap boundary | Pending | Check the current selected wallet association for every protected request. Default to a full handover hold until the independently verified overlap and recovery decision under #336. |
| Approved verified assets, directions, and managed/external paths | Pending | Enforce the selected mint, direction and wallet path before obtaining executable terms and at every subsequent admission step. |
| Exposure, enabled period, revision pin, and revocation | Pending | Implement the approved exposure model with the journal and verify deployment, approval and expiry before admitting new financial work. |
| Monitoring, shutdown operator, and authorized recovery operator | Pending | Keep recovery restricted to the current verified owner of the operation and the separately approved recovery procedure. Preserve durable holds on ambiguous attempts. |

An absent decision blocks live admission. A key, a flag, read-only attestation, wallet association by itself, or the existing frozen deployment's approvals supply no financial authority. Fixture work can proceed on disposable databases. Read-only hosted verification requires its own approval. The final user-operated Mainnet checks require a separate exact-deployment decision.

## Preconditions and shutdown

Before any financial release, verify the exact Preview identity and attestation, Development Privy and Mainnet RPC pins, separately enrolled restricted storage, Jupiter endpoint rights and an exclusive drained organization allocation, and the wallet overlap decision. Confirm the policy is enforceable at review, approve, sign and submit, including concurrent requests and immutable older revisions. Document operational ownership, monitoring, revocation, and rehearsal evidence privately before permitting a human live check.

On shutdown reject new intake, approval, signing and dispatch. Stop use of older enabled deployments as well. Preserve the journal, receipts, quota state and ambiguous holds. Allow only authorized scoped recovery, resolve attempts with finalized evidence or reliable expiry and absence, then drain restricted database sessions before disabling login. Never redispatch on an ambiguous result. See [transaction persistence and rollback](../development-mainnet-transaction-persistence.md).
