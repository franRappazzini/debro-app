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
   enrollment, the valid migration 0004 unresolved-operation index, and
   migration 0007 quota-table access. An eligible execution policy also
   requires the validated managed-swap constraint and continuation index. Open the Owner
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
| `DEBRO_CANARY_POLICY_VERSION`, `DEBRO_CANARY_AUTHORIZATION_FROM`, `DEBRO_CANARY_AUTHORIZATION_UNTIL` | Leave unset in inactive deployments. See [D4-A activation](#d4-a-owner-activation-and-shutdown) for the exact version and UTC window. |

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

The read-only ticket uses the same enrolled wallet and balance reader. Its
planning endpoint writes only quota state. The execution schema requires the
following migrations after 0004.

5. `db/migrations/0005_general_canary_execution.sql`
6. `db/migrations/0006_replace_unsubmitted_continuations.sql`
7. `db/migrations/0007_jupiter_main_quota.sql`
8. `db/migrations/0008_canary_consent_provenance.sql`

Check that `debro_transactions.canary_one_dispatchable_continuation` exists
and `debro_transactions.canary_single_investment_continuation` has been
replaced. Migrations 0005 and 0006 add no runtime grants. Grant the runtime role
`SELECT, INSERT, UPDATE` on `debro_transactions.jupiter_main_quota` after 0007.
After 0008 grant the runtime `SELECT, INSERT` on
`debro_transactions.canary_approval_seals` and
`debro_transactions.canary_finalized_receipts`, and `SELECT` only on
`debro_transactions.canary_legacy_provenance`. The runtime must hold no
`UPDATE`, `DELETE`, `TRUNCATE` or ownership on those three tables. Readiness
rejects a runtime that can mutate append-only consent or legacy evidence.
`canary_reviews` is SELECT/INSERT only for the runtime, with no table or column
UPDATE. Readiness also rejects a superuser, a table owner and any role that can
reach the owner through membership, and it verifies the append-only, TRUNCATE
denial, consent and receipt triggers are enabled. A runtime that inherits a
column-only UPDATE grant fails even when its table ACL has no UPDATE.

### D4-R.3 consent cutover (Owner only)

Migration 0008 adds a trusted `canary_reviews.format` discriminator. Every new
review is `current-v2` and may only authorize through an approval seal written
atomically with its reservation. A `legacy` row is usable only with an explicit
Owner-written `canary_legacy_provenance` record; absence of a marker, a JSON
shape, a timestamp or a campaign key never grants legacy provenance.

The cutover is forward-only and is not performed by this PR:

1. Stop every old writer and dispatcher. Freeze and authenticate a
   pre-D4-R.3 database snapshot or backup.
2. Verify each candidate operation's identity, original review commitment,
   original approval commitment, intent hash, packet/bounds/effects, accounting
   and prior attempt against that frozen source. Record the authenticated
   writer revision and source digest.
3. Apply 0008, insert one provenance row per verified operation, and set only
   those reviews to `format = 'legacy'`. Leave unverifiable, unsubmitted,
   unknown-version or divergent rows untagged; they retain exposure and block
   admission for Owner resolution.
4. Legacy provenance is read-only to the runtime and authorizes only recovery
   and historical reads. It never authorizes a new reservation, signature or
   dispatch. A legacy row may adopt a stored checkpoint only when its target,
   attempt and monotonic revision match the frozen source.

The parent consent is in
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

## D4-A Owner activation and shutdown

Follow these steps only after the Owner separately approves the integrated SHA,
the scope below and the exact UTC authorization window. A merge, passing CI or
Ready deployment conveys no financial authorization.

> **Authorization revision.** The campaign key stays
> `gecko-mainnet-d4a-v1`; the executable amendments are
> `gecko-mainnet-d4a-authorization-v2` with a policy-scoped 10–500 bps Custom
> range and `gecko-mainnet-d4a-managed-sale-v1` for variable-output managed
> sales with a 2,000,000-atom quoted-output cap. They are compiled into the
> reviewed SHA, so activation is Owner-run: deploy the approved SHA and open
> the approved UTC window with
> `DEBRO_CANARY_POLICY_VERSION=gecko-mainnet-d4a-v1`. No SQL campaign scope,
> campaign key, migration or environment variable for the revisions changes.
> Reviews written before the amendments have no revision and remain recoverable
> as Auto with their reservations; new reviews record the revisions in the
> immutable review payload and approval terms and are revalidated at durable
> recheck. D4-A Custom requires v2 provenance at every durable boundary. Do not
> open a window until the Owner has approved the revisions and their ranges.

1. Verify CI passed on the integrated `gecko-mainnet` SHA, and confirm that the
   reviewed draft was integrated. Pin `APPROVED_GECKO_MAINNET_SHA` to that exact
   SHA. Verify Ready and matching Vercel SHA on the disabled Preview before
   authorizing a window. Verify that only the Owner can reach the active
   deployment and its direct URLs. Check that Preview protection has no public
   bypass, the dedicated Privy client and server IDs match, the Owner account is
   associated with the exact selected wallet, and the isolated RPC and database
   enrollment match Mainnet genesis and the dedicated Privy app. Confirm the
   protected audit exception remains valid or the strict audit passes.
2. Verify the recorded application of migrations 0001–0008 and the migration
   rehearsal. Verify the isolated pre-migration Neon backup and recovery branch.
   Take an independent encrypted backup outside Neon before opening the window.
   Restore it in an isolated recovery environment with dispatch disabled.
   Verify the restored enrollment, schema, intents, reviews, reservations and
   recovery checkpoints against the source. Stop if the backup or restore
   evidence is missing, incomplete or inconsistent.
3. Verify the following with a read-only connection as the runtime role. Check
   `current_database()` and `current_user` against the approved isolation record.
   Expect one validated managed-swap constraint, both indexes valid and unique,
   all three quota permissions true, and both excess permissions false. Compare
   the enrollment and journal and grant checks in the Neon section. Review the
   held-operation query above and verify any historical funding continuation
   budget was settled or explicitly declined. Stop on any outstanding reservation,
   uncertain attempt or recovery conflict. Preserve all prior rows.

   ```sql
   SELECT current_database(), current_user;
   SELECT id, genesis, privy_app_id FROM debro_transactions.canary_environment;

   SELECT conname, convalidated, pg_get_constraintdef(oid)
   FROM pg_constraint
   WHERE conrelid = 'debro_transactions.intents'::regclass
     AND conname = 'known_or_managed_submission';

   SELECT indexrelid::regclass AS index, indisvalid, indisunique
   FROM pg_index
   WHERE indexrelid IN (
     'debro_transactions.canary_one_unresolved'::regclass,
     'debro_transactions.canary_one_dispatchable_continuation'::regclass
   );

   SELECT has_table_privilege('debro_transactions.jupiter_main_quota', 'SELECT') AS quota_select,
          has_table_privilege('debro_transactions.jupiter_main_quota', 'INSERT') AS quota_insert,
          has_table_privilege('debro_transactions.jupiter_main_quota', 'UPDATE') AS quota_update,
          has_table_privilege('debro_transactions.jupiter_main_quota', 'DELETE') AS quota_delete,
          has_schema_privilege('debro_transactions', 'CREATE') AS schema_create;
   ```

4. On the disabled Preview, record finalized raw native USDC and AAPLx account
   balances and native SOL lamports for the enrolled wallet, then compare them with
   fresh portfolio and available balances. Have at least 1,000,000 available USDC
   atoms in the validated spend account. Verify actual SOL covers the selected
   packet's upfront requirements and required residual balance for each leg,
   including user-paid network and account setup when applicable. Recheck before
   signing each leg. Stop for missing funds, mismatched balances or a funding
   conversion. Keep the verified Free-plan application quota at 30 GETs per minute.
5. When ready, set the following only on the protected `gecko-mainnet` Preview.
   Keep the dedicated secrets and identifiers in the settings table above. Replace
   both timestamp placeholders with the Owner-approved UTC instants in
   `YYYY-MM-DDTHH:mm:ssZ` or `YYYY-MM-DDTHH:mm:ss.sssZ` format. The start is
   inclusive, the end exclusive, and their difference is at most 30 minutes.
   Choose the times with sufficient deployment and finality time. If deployment
   overruns the approved window, shut down. Automatic extensions are forbidden.

   ```dotenv
   NEXT_PUBLIC_DEBRO_CANARY=true
   DEBRO_ENVIRONMENT=gecko-mainnet
   DEBRO_CANARY_NETWORK=mainnet
   DEBRO_AUDIT_CONTEXT=gecko-mainnet
   DEBRO_CANARY_AUDIT_ACCESS=protected-owner-only
   APPROVED_GECKO_MAINNET_SHA=<reviewed-integrated-40-character-lowercase-SHA>
   DEBRO_CANARY_POLICY_VERSION=gecko-mainnet-d4a-v1
   DEBRO_CANARY_AUTHORIZATION_FROM=<approved-UTC-start>
   DEBRO_CANARY_AUTHORIZATION_UNTIL=<approved-UTC-end>
   DEBRO_CANARY_READ_ONLY=false
   DEBRO_CANARY_JUPITER_REQUESTS_PER_MINUTE=30
   DEBRO_CANARY_ENABLE_BALANCES=true
   DEBRO_CANARY_ENABLE_ORDERS=true
   DEBRO_CANARY_ENABLE_APPROVAL=true
   DEBRO_CANARY_ENABLE_RESERVATIONS=true
   DEBRO_CANARY_ENABLE_SIGNING=true
   DEBRO_CANARY_ENABLE_EXECUTION=true
   DEBRO_CANARY_ENABLE_SIGNING_HARNESS=false
   DEBRO_CANARY_ENABLE_DEPOSITS=false
   DEBRO_CANARY_ENABLE_WITHDRAWALS=false
   ```

   The Owner deploys the pinned SHA and confirms Vercel-managed `VERCEL_ENV=preview`,
   `VERCEL_GIT_COMMIT_REF=gecko-mainnet` and `VERCEL_GIT_COMMIT_SHA` equal to the
   pin. Confirm the correct protected deployment and the approved live window
   before using a confirmation control.
6. In the normal AAPLx ticket, select **Buy**, enter **1 USDC**, and open
   **Review order**. Confirm the exact native USDC and verified AAPLx mints,
   selected wallet, input of 1,000,000 raw USDC atoms, minimum output, slippage,
   price impact, trading rate, network fee and payer, account setup and payer,
   and any required native SOL. The only eligible purchase packets are supported
   JupiterZ and managed-swap v0 direct buys. Require fresh verified simulation
   for the reviewed message. The Owner alone confirms and signs that message
   through Privy. The server records the claim, then uses Jupiter managed
   `/execute` once with the original request ID.
7. Wait for independent finalized RPC reconciliation and confirm that the
   journal settled. Verify with finalized `getTransaction` in both `base64`
   and `jsonParsed` encodings at `maxSupportedTransactionVersion=0`, and
   `getSignatureStatuses` with `searchTransactionHistory=true`. Match the
   original message, signer slots, slot, exact 1,000,000 USDC debit,
   actual AAPLx raw credit, reviewed minimum output, on-chain fees, fee payer,
   and account setup and payer. Managed buy credit can differ from the quote
   within the reviewed effects and minimum output. Check the journal's actual
   values and refresh Portfolio and available balances at or after the finalized
   slot before considering the sale.
8. While still inside the same approved window, the Owner may separately review
   and authorize one AAPLx sale. Enter a quantity whose **raw** token input is at
   most the purchase's finalized raw credit and currently available. Use Sell
   Max only when the available raw AAPLx is within the acquired quantity. Verify
   the exact raw review input if scaling or existing holdings affect the
   displayed quantity. A supported fixed-output JupiterZ v0 quote for at most
   2,000,000 raw USDC atoms remains eligible. A managed ExactIn sale is eligible
   only when its quoted **and** independently simulated output are both at most
   2,000,000 USDC atoms, its approved minimum is the instruction-derived floor,
   and the review carries `gecko-mainnet-d4a-managed-sale-v1` plus the v2
   authorization. Initial discovery is unrestricted. Stop if no conforming
   sale is available. Immediately before approval, the independently refreshed
   simulation is authoritative: stop if it yields more than 2,000,000 atoms
   even when the frozen review was within the cap and its normalized
   commitment agrees. The persisted review payload is digest-bound and the
   durable approval terms are revalidated at signing, dispatch and recovery.
   Review costs and balances again. The Owner confirms and
   signs the exact sale once. Apply the same independent finalized RPC and
   journal checks as for the purchase, including exact AAPLx debit and
   on-chain minimum USDC credit. Managed settlement may be favorable and exceed
   2,000,000 atoms; accept it only after the exact debit and minimum are
   independently verified, never as an incident by itself. Reject invalid debit
   or below-minimum credit. Refresh Portfolio and available balances again.
9. Shut down on completion, expiry or any stop condition. Immediately block
   access to every financial-enabled Preview URL, including the direct URLs for
   superseded deployments. Set `DEBRO_CANARY_READ_ONLY=true`, set
   `DEBRO_CANARY_ENABLE_ORDERS`, `DEBRO_CANARY_ENABLE_APPROVAL`,
   `DEBRO_CANARY_ENABLE_RESERVATIONS`, `DEBRO_CANARY_ENABLE_SIGNING` and
   `DEBRO_CANARY_ENABLE_EXECUTION` to `false`, and remove
   `DEBRO_CANARY_POLICY_VERSION`, `DEBRO_CANARY_AUTHORIZATION_FROM` and
   `DEBRO_CANARY_AUTHORIZATION_UNTIL`. Keep the signing harness, deposits and
   withdrawals disabled. The Owner redeploys the reviewed SHA with these
   settings, verifies it is read-only and keeps the financial-enabled instances
   inaccessible. Keep Owner-only balances and RPC history available for
   ongoing reconciliation. If access cannot be isolated or unauthorized dispatch
   is suspected, revoke the dedicated Jupiter credential and follow incident
   response. Assume any already claimed attempt can still land.
10. Preserve the protected CI and deployment records, authorization, backup and
    grant verification, before and after balances, raw reviewed and realized
    amounts and costs, message commitment, operation ID, provider request ID,
    final signature and slot, and any checkpoint or conflict. Keep every journal
    row, review, hold and checkpoint. Redact credentials, tokens and private
    identity records from the repository and PR. D4-B and D4-C require their own
    reviewed policy and explicit Owner authorization.

**Stop immediately** on a failed, refused or changed signature, an expired or
stale review, a missing or mismatched wallet, asset, account, signer, message,
fee or balance, unexpected finalized effects, ambiguous or failed execution,
uncertain submission, unavailable finality, or conflicting provider, RPC or
journal evidence. Disable financial capability and record what happened. For
a claimed or uncertain submission, continue read-only reconciliation and hold
the reservation until the journal independently settles it or the Owner follows
incident recovery. Never retry, sign a replacement, or create a second review to
bypass a claimed or uncertain attempt. A definitively unsubmitted expired
operation with no claim can release through normal expiry. A replacement then
requires explicit Owner review in a valid authorized window under the same
campaign limits.
