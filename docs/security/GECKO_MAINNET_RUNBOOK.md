# gecko-mainnet canary deployment and activation

**C3.1 status** — Proposed environment, inactive policy and no deployment. Scope is one Owner, one isolated wallet, native USDC and exact-mint AAPLx, and sponsored JupiterZ. The implementation shares the DeBro application, RPC and Jupiter contracts. Approval, reservation, signing, execution, deposit and withdrawal capabilities are disabled. Read-only Mainnet services remain disconnected from broker routes.

## Create the environment after C3 review

1. The Owner reviews and integrates C3 through draft PR #141 into `gecko` after authorizing the remaining blocks. Record the exact reviewed integrated SHA. Create `gecko-mainnet` from that SHA only after explicit Owner approval. Preserve the roles and configuration of `development`, `staging`, `main`, `dev3` and `gecko`. C3.1 supplies a boot guard that prevents the canary from serving the standard application until the reviewed isolated entry points exist.
2. Verify Git integration and the Ignored Build Step in Vercel. The checked-in wildcard disables deployments except `main`, `staging`, `development` and `gecko`. Authorize future changes only for the new branch and leave production configuration untouched. Use branch-scoped Preview variables if independently configurable access is available. A Vercel custom environment is optional. If the current plan cannot protect every branch and generated deployment URL, use a separate protected Preview project or stop. Verify explicit membership, no public bypass links and a separate cookie origin. Require a built and READY deployment of the exact SHA, then verify protection unauthenticated and from an unauthorized account. [Variables](https://vercel.com/docs/environment-variables) · [Deployment Protection](https://vercel.com/docs/deployment-protection)
3. Reuse an existing isolated Neon database and role if ownership, origin and data boundaries can be proved. Otherwise the Owner provisions them. Use a distinct database with a restricted runtime role and TLS, backups and restricted access to review packets and journal history. Confirm database name, role, endpoint and migration state before applying migrations. Apply 0001, 0002 and 0003 in order to a fresh database. For an existing isolated database, apply only pending migrations. In C3.1 the scripts apply these only to a disposable local cluster. Enrollment of the single `canary_environment` record requires a separate operator step after confirming the immutable genesis and isolated Privy application ID. The migration leaves enrollment empty. Never enroll the development or production journal. Verify a mismatched application ID fails and exercise backup and restore before using the journal.
4. Verify a dedicated Privy project, Origin allowlist, separate app ID and credentials, user-token audience and the Owner's linked Solana wallet in that project. Bind the verified Privy user ID and the selected wallet on the server. The diagnostic wallet is incompatible with this authorization contract and is excluded. Plan on creating an isolated embedded wallet for the Owner, or have the Owner verify a suitable existing wallet already linked to the isolated application. Any test funding is separately authorized and performed by the Owner. A zero-SOL wallet is compatible only with individually verified sponsored orders.
5. Verify a dedicated Mainnet RPC endpoint with the pinned Mainnet genesis, independent of URL or branch names. Qualify simulation RPC for original-blockhash v0 packets, returned accounts, pre/post token and lamport arrays, inner instructions, freshness and rate limits. Qualify retention, finalized history and archival access separately. Use exact native USDC and verified AAPLx identities and Token Program variants. Verify issuer configuration and the mint registry against the same network. Jupiter requests use the official Swap V2 `/order` endpoint. CoinGecko remains the research source and is ineligible for policy valuation until source qualification. [Jupiter Order API](https://developers.jup.ag/docs/api-reference/swap/order)
6. Confirm environment restrictions and isolated service provenance independently of configuration strings. Verify the regular broker continues to display Devnet holdings and indicative Mainnet research. A branch name and the ownership of a configured key are independent controls. Confirm log and trace redaction, encrypted storage and limited retention for order packets and provider references.

## Configuration names

| Variable | Purpose |
| --- | --- |
| `DEBRO_ENVIRONMENT` | Explicit server selector. Use `gecko-mainnet` only for the isolated deployment. |
| `VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF` | System metadata must corroborate Preview and the approved branch. |
| `DEBRO_CANARY_NETWORK`, `DEBRO_CANARY_READ_ONLY` | Explicit Mainnet and read-only posture, both required. |
| `DEBRO_CANARY_RPC_URL` | Dedicated HTTPS RPC with pinned genesis verified at use. |
| `DEBRO_CANARY_DATABASE_URL` | Dedicated PostgreSQL endpoint and role with TLS. Enrollment must match genesis and Privy app. |
| `DEBRO_CANARY_PRIVY_APP_ID`, `DEBRO_CANARY_PRIVY_APP_SECRET` | Isolated server verifier and wallet resolver credentials. Never fall back to the normal app. |
| `DEBRO_CANARY_OWNER_ID`, `DEBRO_CANARY_WALLET` | Server-only allowlist for the verified Owner and their selected, associated isolated wallet. |
| `DEBRO_CANARY_JUPITER_API_KEY`, `DEBRO_CANARY_COINGECKO_API_KEY` | Dedicated provider credentials. Only the Jupiter order reader consumes its dedicated key in C3.1. |
| `NEXT_PUBLIC_PRIVY_APP_ID`, `NEXT_PUBLIC_PRIVY_CLIENT_ID` | Existing standard app client settings. C3.2 must explicitly wire the isolated app's public identifier and prove agreement with the isolated server verifier before lifting the canary boot guard. |

Use no public capability settings. C3.1 rejects `DEBRO_CANARY_ENABLE_*` configuration and leaves all financial capabilities disabled in code. Future capability controls require an approved versioned policy, server-authenticated account and selected wallet, mint and router match, evidence checks, exposure bounds and independent activation for each action.

## Approval and operating sequence

- For signing approval, require a strict dependency audit, verified Preview protection, isolated application, exact selected-wallet read, fresh mints and balances, exact order and simulation, independently trusted valuation, reviewed time-bound policy, journal integration and recovery readiness. Confirm actionable terms are committed to the exact original message, original payer assignments, active session and explicit user approval. Test sign-only compatibility with non-financial fixtures before considering an actual order.
- For execution approval, establish one unresolved operation at a time, atomic approval and spend-account reservation, last-moment independent rechecks, durable submission claim, no automatic resubmission, and reviewed native and historical reconciliation. Verify effective fees, cumulative budget and emergency disable. Conduct separately authorized controlled testing. Approvals for signing and execution are independent, and zero taker SOL debit is required for the proposed initial scope.
- Before participant access, require reconciled Owner-only trials, separately authorized funded sell evidence, tested user isolation, approved geographic and legal eligibility, written budget and limits, tested abuse controls, protected access and a named incident operator. Review whether the experiment still needs to exist after the event.

## Recovery and shutdown

Alert on unsigned review validity failures, provider or RPC rate limits, stale or missing valuation, fee or route changes, unmatched effects, backlog age, conflicting history and any unresolved operation. Monitor by internal operation ID in access-controlled logs with sensitive packet, session and provider fields redacted.

Disable approvals, signing and dispatch independently at the server first. Stop new orders and restrict access. Roll back only to an approved build with all financial capabilities off. Keep the database, archive, read-only RPC access and the recovery worker available to the incident operator. Preserve ambiguous holds and all evidence across redeployments. Continue bounded recovery using the recorded window and signed slot evidence. A candidate must pass finalized identity, economic and historical account-state checks before settlement. A complete finalization-window absence proof needs an independently qualified archive and coverage verification. Escalate gaps and conflicts to the Owner and retain holds. Expiry, a missing lookup, provider failure, a scanned address page and a shutdown grant no release authority.

## Infrastructure inventory

| Item | Verified | Pending Owner verification |
| --- | --- | --- |
| Vercel | Existing project associated with PR #141. GitHub reported `Canceled by Ignored Build Step` for the reviewed C2 head. | Current Ignored Build Step command and overrides, Preview protection by hostname and plan, reusable protected project, branch-scoped settings. |
| PostgreSQL/Neon | Journal uses injected PostgreSQL connections and ordered SQL migrations. Disposable cluster validates the schema. | Dedicated database/role, resource IDs and isolation, runtime grants, backups, migration owner and archival retention. |
| Privy | Official SDKs and standard app flow exist. The isolated verifier contract is implemented. | Canary project and client IDs, callback and authorized origin settings, service credential ownership, Owner account and wallet availability. |
| RPC | Public Mainnet genesis and opt-in diagnostic balances/simulation were verified. | Dedicated live and archival provider plan, endpoint identity, call limits, independently verifiable historical account state and completeness. |
| Jupiter and CoinGecko | Existing server transports and exact Mainnet research registry. | Isolated credentials and quota, suitable independent valuation feed and terms, price-unit and timestamp proof. |

Provider resources were not changed. See the [C3.1 evidence and open gates](../evidence/jupiter-spot-quotes/C3_1_MAINNET_READINESS.md).
