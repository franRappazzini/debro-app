# Owner-only gecko-mainnet Preview

C3.2 prepares the isolated application and a synthetic signing harness. The committed
campaign policy is inactive. Approval, reservation, signing of financial packets,
execution, deposits and withdrawals default off. Provisioning, deployment, campaign
approval and funded tests have separate Owner gates.

## Vercel

1. Review and manually integrate PR #141 into `gecko`. Record the exact integrated
   SHA. Configure Preview protection and stage the environment and database
   settings before the separately authorized creation of `gecko-mainnet`
   from that SHA. Keep builds skipped until branch settings are in place.
2. In the isolated Preview project, require Vercel Authentication on every generated
   deployment URL and branch alias. Restrict project access to the Owner. Disable
   share links and protection bypasses. Verify both unauthenticated and non-Owner
   requests are denied on every hostname. If existing Preview project membership
   cannot be isolated, use a dedicated protected project. Keep production and
   existing Preview project settings intact. [Vercel Deployment Protection](https://vercel.com/docs/deployment-protection)
3. The checked-in `git.deploymentEnabled` permits `gecko-mainnet` alongside
   the existing branch entries. In the dedicated project, set the production
   branch to a separate disabled ref. Configure the Ignored Build Step to allow
   the authorized branch and SHA once its settings are ready. Exit 1 allows a
   build, exit 0 skips it. Set `APPROVED_GECKO_MAINNET_SHA` to the integrated
   SHA only after the isolated settings are ready. If branch-scoped variables
   require the branch to exist first, leave this setting unset until configuration
   is complete. Use this Ignored Build Step in the isolated project.

   ```sh
   if [ "$VERCEL_ENV" = preview ] &&
      [ "$VERCEL_GIT_COMMIT_REF" = gecko-mainnet ] &&
      [ -n "$APPROVED_GECKO_MAINNET_SHA" ] &&
      [ "$VERCEL_GIT_COMMIT_SHA" = "$APPROVED_GECKO_MAINNET_SHA" ]; then
     exit 1
   fi
   exit 0
   ```

   [Vercel Git Configuration](https://vercel.com/docs/project-configuration/git-configuration#git.deploymentenabled) ·
   [Vercel Ignored Build Step](https://vercel.com/docs/project-configuration/project-settings#ignored-build-step)
4. Attach the branch-scoped settings below. Expose Vercel system environment
   metadata. Use the existing Node 26 build and lockfile. After manually
   verifying Preview protection and audit approval, the isolated build command
   can run `node scripts/security/audit.mjs && npm run build`. Save the full audit
   output. Strict auditing can be run separately using `npm audit --audit-level=high`.
5. Verify the deployment reports Ready for the reviewed SHA and that the canary
   instrumentation starts without an isolation error. Startup checks Preview
   metadata, public/server Privy app ID equality, Mainnet RPC genesis, database
   enrollment, and the migration 0004 unresolved-operation index. Open the Owner
   login, obtain an approved Privy cookie, and verify a successful
   `GET /api/auth/session` returns the expected Owner. An isolation failure can
   refuse HTTP requests even after Next.js reports Ready. A token from another
   Privy app or another user must receive 401. Before balance activation,
   `GET /api/portfolio` reports Mainnet with unavailable funds and positions.
   The review and signing-harness APIs are unavailable when their flags are off.

| Setting | Classification and exact value |
| --- | --- |
| `VERCEL_ENV`, `VERCEL_GIT_COMMIT_REF` | Vercel-managed. Require `preview` and `gecko-mainnet`, respectively. |
| `VERCEL_GIT_COMMIT_SHA`, `APPROVED_GECKO_MAINNET_SHA` | The Vercel commit SHA and the operator-pinned integrated SHA for the Ignored Build Step. |
| `NEXT_PUBLIC_DEBRO_CANARY` | Public build-time flag. Set `true` on this Preview only. |
| `NEXT_PUBLIC_PRIVY_APP_ID` | Public build-time ID of the isolated Privy app. Must equal the dedicated server ID. |
| `NEXT_PUBLIC_PRIVY_CLIENT_ID` | Public build-time client ID belonging to that same app. |
| `DEBRO_ENVIRONMENT`, `DEBRO_CANARY_NETWORK`, `DEBRO_CANARY_READ_ONLY` | Server selectors. Set `gecko-mainnet`, `mainnet`, `true`. |
| `DEBRO_CANARY_RPC_URL` | Server secret. Dedicated HTTPS Mainnet RPC that provides finalized history and original-blockhash v0 simulation with inner instructions, account snapshots and indexed balance metadata. |
| `DEBRO_CANARY_DATABASE_URL` | Server secret. Isolated Neon runtime URL with `sslmode=verify-full`. |
| `DEBRO_CANARY_PRIVY_APP_ID`, `DEBRO_CANARY_PRIVY_APP_SECRET` | Server verifier settings for the isolated Privy app. Only the app ID is also public. |
| `DEBRO_CANARY_OWNER_ID`, `DEBRO_CANARY_WALLET` | Server allowlist. Verified `did:privy:…` and its associated dedicated Solana address. |
| `DEBRO_CANARY_JUPITER_API_KEY`, `DEBRO_CANARY_COINGECKO_API_KEY` | Server secrets. Dedicated Jupiter Swap V2 and CoinGecko Pro credentials. |
| `DEBRO_AUDIT_CONTEXT`, `DEBRO_CANARY_AUDIT_ACCESS` | Set `gecko-mainnet` and `protected-owner-only` after verifying protection and governance approval. |
| `DEBRO_CANARY_ENABLE_BALANCES`, `DEBRO_CANARY_ENABLE_ORDERS` | Server controls. Omit or set `false` initially. Orders require balances. |
| `DEBRO_CANARY_ENABLE_SIGNING_HARNESS` | Server control for synthetic packets only. Omit or set `false` except during interactive verification. |
| `DEBRO_CANARY_ENABLE_APPROVAL`, `DEBRO_CANARY_ENABLE_RESERVATIONS`, `DEBRO_CANARY_ENABLE_SIGNING`, `DEBRO_CANARY_ENABLE_EXECUTION` | Independent server controls. Omit or set each to `false`. Any `true` requires a separately reviewed approved policy and authorization window. |
| `DEBRO_CANARY_ENABLE_DEPOSITS`, `DEBRO_CANARY_ENABLE_WITHDRAWALS` | Leave omitted or `false`. Both are outside the initial investment campaign. |
| `DEBRO_CANARY_POLICY_VERSION`, `DEBRO_CANARY_AUTHORIZATION_FROM`, `DEBRO_CANARY_AUTHORIZATION_UNTIL` | Leave unset in C3.2. A future authorized campaign requires the approved code policy version and UTC ISO timestamps spanning at most 30 minutes. |

Rebuild and redeploy the reviewed SHA for changes to public settings. Do not
reuse normal `PRIVY_APP_SECRET`, `DATABASE_URL`, `JUPITER_API_KEY` or
`COINGECKO_API_KEY` for the canary. Verify the public client ID in the isolated
Privy Dashboard. The public ID equality check corroborates configuration, while
Privy verifies token audience and the application enforces the Owner allowlist.

## Neon

Provision a dedicated database with separate credentials, preferably in a
separate Neon project and a nearby region. Start from an empty database or an
approved dedicated canary backup. Use a direct TLS connection as the migration
owner. Use the pooled TLS connection for the serverless runtime. Use standard
PostgreSQL roles, with runtime excluded from admin memberships. Create the
database as `debro_gecko_mainnet`. Create the runtime account as migration
owner with `CREATE ROLE debro_canary_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`
and set its password with psql's `\password debro_canary_runtime` prompt. [Neon role management](https://neon.com/docs/manage/roles)

Run the migrations in order from the repository root using `psql -X -v ON_ERROR_STOP=1 -f <path>`.
Use securely configured direct connection parameters. Record applied migration
names and reviewed SHA. For an existing isolated database, apply only the
pending files.

1. `db/migrations/0001_transaction_journal.sql`
2. `db/migrations/0002_offline_investment_lifecycle.sql`
3. `db/migrations/0003_mainnet_readiness.sql`
4. `db/migrations/0004_canary_investment_lifecycle.sql`

As migration owner, verify the database name, current role and exact isolated
Privy ID, then enroll once. Set the psql `privy_app_id` variable to the isolated
public app ID using `-v privy_app_id=<isolated-id>`. An existing enrollment
must be verified before any change.

```sql
SELECT current_database(), current_user;
SELECT id, genesis, privy_app_id FROM debro_transactions.canary_environment;

INSERT INTO debro_transactions.canary_environment (id, genesis, privy_app_id)
VALUES ('gecko-mainnet', '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', :'privy_app_id');

GRANT CONNECT ON DATABASE debro_gecko_mainnet TO debro_canary_runtime;
GRANT USAGE ON SCHEMA debro_transactions TO debro_canary_runtime;
GRANT SELECT ON debro_transactions.canary_environment TO debro_canary_runtime;
GRANT SELECT, INSERT ON debro_transactions.canary_reviews TO debro_canary_runtime;
GRANT SELECT, INSERT, UPDATE ON debro_transactions.intents, debro_transactions.canary_recovery
  TO debro_canary_runtime;

SELECT table_name, column_name, is_nullable
FROM information_schema.columns
WHERE table_schema = 'debro_transactions' AND column_name IN ('canary_review_id', 'canary_policy', 'exposure_microdollars');

SELECT conname, convalidated FROM pg_constraint
WHERE conrelid = 'debro_transactions.intents'::regclass
  AND conname IN ('canary_accounting_profile', 'known_or_managed_submission');

SELECT to_regclass('debro_transactions.canary_one_unresolved');
SELECT id, genesis, privy_app_id FROM debro_transactions.canary_environment;
```

The runtime role must lack CREATE, DELETE and enrollment mutation privileges.
Verify schema grants and check exactly one enrollment row. A one-time startup
test with a mismatched Privy app and a separate disposable test deployment
must fail. Confirm the backup retention window covers the incident response
window. Take an encrypted backup before migration and before any campaign,
restore into an isolated recovery database and verify pending rows, approval
payloads and recovery revisions. Keep dispatcher disabled on any restore.

## D3.4 bounded investment authorization

An existing read-only Preview can start with migrations through 0004. The
read-only ticket uses the same enrolled wallet and balance reader and writes
neither reviews nor reservations. Before a separately approved D4 campaign,
the migration owner must apply and verify these two migrations in order in
the isolated database.

5. `db/migrations/0005_general_canary_execution.sql`
6. `db/migrations/0006_replace_unsubmitted_continuations.sql`

Check that `debro_transactions.canary_one_dispatchable_continuation` exists
and `debro_transactions.canary_single_investment_continuation` has been
replaced. The migration adds no runtime grants. The parent consent is in
`intents.approval.terms.parent` on the funding row. The review commitment binds
the consent and exact funding message. An automatic purchase approval records
`approval.origin.kind = 'parent-investment'` and carries the funding ID,
commitment and finalized evidence. Each purchase still has its own review,
packet, request ID, deadline, reservation and one-shot dispatch claim.

Review the parent and both legs together during recovery. Before funding
finality, the initial reservation covers the entire authorized USDC budget.
After finality, the hold covers the remaining balance or transfers to an
approved child. Inspect each linked child's `attempt_id`, status and recovery
checkpoint. An expired child with no dispatch claim may be replaced with a
fresh review and exact message. Keep a claimed child's hold through ambiguity
and reconcile the existing transaction. After funds have been converted, a
cancellation leaves the native credit in the wallet. It requires either no
child claim or the applicable manual recovery procedure.

For rollback, first disable every financial capability and keep reconciliation
available. Preserve the journal, reviews and checkpoints. A read-only
deployment can run with migration 0006 retained. Restoring the older
continuation index may fail after replacement history exists because older
indexing treats expired unsubmitted rows as live. Do not delete history to
make a rollback succeed. Inspect the retained journal and choose a rollback
that preserves it under Owner review.

## Privy and synthetic signing

Set up a dedicated Privy application and app client. Add the exact protected
Preview URL to Allowed Origins and configure the matching Google callback
under the approved login methods. Enable email, Google and Solana-only wallet
login. For the embedded test use the SDK's Solana wallet creation for users
without wallets. Ethereum wallet creation is off. Use a dedicated Owner
account and wallet, verify their association in the isolated app, and set
the Owner ID and wallet variables. Keep the app secret server-side. [Privy sign-only](https://docs.privy.io/wallets/using-wallets/solana/sign-a-transaction)

1. Verify the Preview is Owner-only and serves the reviewed SHA. Enable
   `DEBRO_CANARY_ENABLE_SIGNING_HARNESS=true` for the test. Keep all financial
   capabilities disabled. Sign in as the Owner and open `/signing-harness`.
2. Select the isolated **Privy embedded Solana wallet** and a profile. Run
   **Approve and sign test packet** once each for two empty, two pre-signed,
   three empty and three pre-signed. The button is the consent action. This
   diagnostic uses Privy's per-request sign-only option without its transaction
   presentation screen. The wallet signs outside slot zero. Success reads
   **Signature and message integrity verified** after independent server
   verification. Each packet has a random blockhash and a single instruction
   targeting the non-executable Clock sysvar, with no durable nonce or transfer.
3. If a test stops, record the displayed stage and sanitized result. Report a
   timeout as a failed attempt and reload before retrying. To check failure
   handling without another signature, sign out and reopen the harness to
   confirm access is gated, or block the harness API locally in the browser and
   verify that preparation fails without a wallet request. Cancellation,
   malformed signatures and packet and session expiry are exercised offline.
4. Record the exact SHA, SDK version, wallet type and outcome for each profile.
   Capture only the rendered result. Keep request and response bodies out of
   evidence. Synthetic success verifies sign-only packet compatibility for the
   tested wallet. Investment confirmation, Jupiter signing and settlement each
   require their own evidence. Turn the harness flag off when finished.

## Read-only activation and campaign proposal

Enable balance reads first, and check the selected linked wallet, native USDC
and verified holdings. Next enable order preparation only. Review on
`/assets/aaplx?network=mainnet`. Check fresh evidence, exact raw Sell Max,
order economics, and a disabled confirmation button. RFQ orders may be
unavailable on an unfunded wallet. Do not use the historical B3 diagnostic
wallet. CoinGecko market context remains indicative. The current contract
leaves scaled pricing units unverified, preventing a portfolio value or a
qualified price comparison when inputs are incompatible.

| Policy `gecko-mainnet-draft-2` | Inactive proposal |
| --- | --- |
| Assets and routing | One isolated Owner wallet, native USDC against verified AAPLx, sponsored JupiterZ v0, with a reviewed two- or three-signer layout. |
| Capital | Up to 10 USDC, exactly 10,000,000 raw atoms, on one purchase. |
| Liquidation and volume | One sell from verified available raw atoms, capped at the actual position acquired in the finalized buy. Up to 12 USDC of sell proceeds and 22 USDC cumulative settled turnover. This leaves 2 USDC of upside headroom without increasing purchase capital. USD exposure is tracked separately only when independently qualified USD rates exist. |
| Slippage and price impact | 0 bps and exact minimum equal to expected output, with at most 150 bps absolute provider price impact. |
| Trading costs | At most 125 bps provider-reported trading rate, with verified exact transfer deltas and zero additional taker debit. B3 reached 119 bps. |
| Sponsor costs | At most 18,000 lamports combined signature/priority fees and 1,559,560 lamports effective rent. Require zero additional taker SOL debit and zero unexplained effects. The B3 and C3.1 rent difference is verified from allocation, CPI and runtime balances. |
| Evidence and window | Up to 30 seconds, clipped by session, provider, mint, balance, blockhash and campaign deadlines. One approved window up to 30 minutes and at most one unresolved operation. |

The general financial controls and independent USD limits remain in the original
policy. A different wallet, asset, scope or campaign requires a separate Owner
decision. Funded existing-account buys, partial spends, partial and full sells
into an existing USDC account, unchanged positive taker SOL, and observed
finalized RPC shape remain required live evidence for controlled progression.

## Monitoring, disable and recovery

Monitor by internal operation ID. Keep provider references, packet bytes,
credentials, wallet snapshots and session identifiers out of logs. The Owner
can inspect the pending backlog with a read-only database session.

```sql
SELECT i.id, i.status, i.reservation, i.submission_at_ms,
       i.provider_outcome->>'signature' IS NOT NULL AS has_provider_signature,
       r.progress->>'status' AS recovery_status,
       r.progress #>> '{conflict,reason}' AS conflict_reason
FROM debro_transactions.intents i
LEFT JOIN debro_transactions.canary_recovery r ON r.id = i.id AND r.environment = 'gecko-mainnet'
WHERE i.canary_policy IS NOT NULL AND i.reservation = 'held'
ORDER BY i.updated_at_ms;
```

In an incident, block protected Preview access, disable approval, reservation,
signing and execution separately, and stop new order reads. Redeploy a reviewed
disabled build and revoke isolated Jupiter credentials if dispatch is suspected.
Preserve the canary database and restore visibility only on the protected
read-only deployment. Keep read-only RPC history access available. The Owner's
authenticated AAPLx ticket polls the outstanding operation with financial
flags off when the selected wallet is visible through the balance read control. Watch for stale or contradictory evidence, provider errors, missing
finalized metadata and recovery pages with incident or conflict status.

A committed submission is one-shot. Jupiter's reported signature is stored in
the provider outcome as a lookup hint. The journal records the independently
verified final signature on settlement. A missing report, a finalized unrelated
transaction, or three unavailable lookups with backoff triggers bounded finalized
wallet-history recovery. Recovery compares the exact approved v0 message and
all occupied submitted slots for the reviewed two- and three-signer layouts.
The 1,024-slot discovery window and cumulative 64-page budget limit search
work. A scan without a candidate can restart from the newest page after
30 seconds to catch later finality. Checkpoints preserve the scan cursor,
candidate and conflict evidence across restarts. An exhausted or conflicting
scan leaves the operation pending. Final settlement requires
the exact finalized v0 message and cryptographic signatures,
indexed token and lamport changes, fee and matching parsed CPI. Standard RPC
provides no atomic historical binary token account-state snapshots. The live
profile uses the previously reviewed instruction and simulation state plus
matching transaction metadata. An independently verified finalized failure
settles only if both RPC encodings establish the exact sponsor fee, unchanged
token balances, and empty CPI traces. Missing owner, program, balance or CPI fields
leave the reservation in place. Preserve holds after a timeout, losing the
response, conflicting history or an inconclusive finality check, and escalate
to the Owner. No automatic absence proof or financial resubmission is in scope.
[Jupiter Execute](https://developers.jup.ag/docs/api-reference/swap/execute) ·
[Solana finalized transactions](https://solana.com/docs/rpc/http/gettransaction) ·
[Solana address history](https://solana.com/docs/rpc/http/getsignaturesforaddress)
