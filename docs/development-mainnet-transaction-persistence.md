# Development Mainnet transaction persistence

[#328](https://github.com/franRappazzini/debro-app/issues/328) prepares an isolated transaction schema and role. The Development Preview continues with financial capabilities disabled. Neither the read-only Mainnet wallet path nor the optional market path needs this role. The schema bootstrap, enrollment, login and financial activation each require Owner authorization.

## Schema and runtime contract

The Development Preview uses application identity `development`, Solana Mainnet and its own Privy app. Keep the existing `preview/development` Neon `neondb` quota-only baseline, migration 0007 and `debro_development_market` grants. The transaction schema lives in the same verified Development branch. The separate role `debro_development_transactions` uses `DEBRO_DEVELOPMENT_TRANSACTION_DATABASE_URL`, scoped to Vercel Preview/`development`; each role uses its own credentials.

| Migrations | Required data and invariants |
| --- | --- |
| 0001, 0002 | Mainnet journal, exact u64 spend atoms, per-user idempotency and unique provider request, message and signature. Bind the approval, wallet, obligation and packet to the reservation. |
| 0003, 0004 | Owner enrollment binds the database to the expected genesis and Privy app. Reviews are scoped by application, user, session and wallet. Journals reference a review and held operations have a unique wallet index. Recovery records retain target commitment and revision. |
| 0005, 0006 | Preserve the existing signer/profile checks and single dispatchable continuation constraint for the journal. |
| 0007, already installed | Keep quota state and role ACLs. Later transaction order/build and market calls need the same verified provider allocation and coordinator; the financial journal login has no quota grants. |
| 0008 | Keep reviews immutable to runtime, consent seals and receipts append-only, and the deferred provenance and receipt constraints. Keep the empty legacy table for compatible queries. There is no canary import. |
| 0011 | Preserve the existing managed-order journal, review identity, provider request uniqueness and submission claim fields. The Development foreign key requires explicit enrollment before either managed or build order rows can be created. |
| [Development constraints and ACLs](../db/development-transactions/prepare.sql) | Require `development` on enrollment and managed orders. Reviews bind the same application and Mainnet in the payload. Legacy unscoped intents are disallowed. The role gets inserts and narrowly scoped updates only where the lifecycle issues them. |

Migration 0001 creates the namespace on an empty original target. The [bootstrap generator](../scripts/prepare-development-transaction-sql.mjs) omits that statement because 0007 already uses the namespace, preserves the historical statements, and replaces their transaction wrappers with one atomic transaction. The reviewed order is preflight → 0001–0006 → 0008 → 0011 → [Development constraints and ACLs](../db/development-transactions/prepare.sql). The baseline rejects extra user tables or views, a canary runtime role, EDGAR, unexpected grants and repeated application. There are no 0009/0010 migrations. The existing full canary migration series has no dependency on this script. The SQL retains existing journal table and index names to support reuse of the existing services.

[Canary runtime](../lib/transactions/canary-runtime.ts) selects only the existing `gecko-mainnet` profile and its dedicated database. Its [startup checks and store](../lib/transactions/canary-storage.mts) require canary enrollment, journal constraints, consent triggers and quota table-level grants. A Development role must never receive that grant set just to satisfy canary startup. A future Development transaction composition must positively verify the Preview ref, pinned TLS endpoint, database login/role, Development enrollment, verified Privy app and Mainnet genesis before opening any journal. Verify the provenance and receipt constraints plus the exact Development column ACLs. Pass the verified application identity through settlement, reservation, recovery, managed order and history operations. The history reader already accepts that identity. The canary transaction runtime and execution services retain their current mount and identity. The Development schema does not authorize new Review, Signing or Submit routes.

## Owner setup after separate authorization

1. In Neon confirm the `preview/development` branch ID and its dedicated pooled and direct endpoint hosts from control-plane metadata. Match both to the approved compute, independently of the deployment URLs. Confirm automatic branching remains disabled and the two existing quota URLs retain their restricted role and exact Vercel scope. Verify the active revision and quota-only grants with the [market persistence diagnostic](development-market-persistence.md) before applying transaction SQL. [Neon connection pooling](https://neon.com/docs/connect/connection-pooling)
2. On the reviewed commit, generate and inspect the exact migration SQL locally. In a private terminal configure libpq `PGHOST` for the pinned **direct** endpoint, `PGDATABASE=neondb`, the authorized Development migration owner in `PGUSER`, `PGSSLMODE=verify-full`, a trusted CA bundle, and a private password mechanism. Verify the host before invoking `psql`. Use neither the application URL nor release/canary/admin credentials from Vercel. Avoid any logging that prints connection options or the credential source.

   ```sh
   node scripts/prepare-development-transaction-sql.mjs > /tmp/debro-development-transaction-bootstrap.sql
   psql -X -v ON_ERROR_STOP=1 -f /tmp/debro-development-transaction-bootstrap.sql
   ```

3. Keep the new role `NOLOGIN`. In the same approved direct session, enroll only the independently verified Development Privy app after its identity gate has passed. The role cannot do this itself. Obtain the approved app ID from Privy separately from the deployed variable.

   ```sql
   \prompt 'Approved Development Privy app ID: ' development_privy_app_id
   INSERT INTO debro_transactions.canary_environment (id, genesis, privy_app_id)
   VALUES ('development', '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', :'development_privy_app_id');
   \unset development_privy_app_id
   ```

4. Separately authorize credentials. Set a generated temporary password privately for the precreated role, reset it through the Neon control plane on the Development branch, and put the replacement in the scoped Development transaction URL. Use the pinned pooled host for bounded serverless transactions with prepared statements disabled and verified TLS, as a separate secret from the market URLs. Keep the direct migration credential outside Vercel. Enable `LOGIN` only when the role setup is authorized and ready to attest. [Neon restricted roles](https://neon.com/docs/manage/roles#create-a-restricted-role-without-exposing-its-password)
5. Verify in a private, read-only operator context for the exact Preview revision. Confirm the endpoint and TLS checks before connection, then confirm `current_database() = 'neondb'` and `current_user = session_user = 'debro_development_transactions'`. Compare the sole enrollment row to the expected app and genesis without logging its contents. Check the role is neither owner nor member of another role and has no DDL, temporary table, quota or EDGAR privileges. Check `canary_approval_seals` and `canary_finalized_receipts` for insert/select only, `canary_reviews` for insert/select only, `canary_legacy_provenance` for select only, and the permitted update columns against the committed SQL. Include the absence of update/delete/truncate privilege on append-only tables and the enabled deferred provenance and receipt triggers. Separately verify that the market role still reaches only the quota table. Report verdicts, commit and deployment ID without records or credentials.
6. Keep trading disabled pending the exact Preview and provider gates, cross-environment wallet acceptance and a reviewed integration of the existing execution and reconciliation paths. Apply no scripts to `gecko-mainnet`, staging or production.

## Shared Mainnet wallet acceptance

A user can associate the same external wallet with two Privy applications. On Mainnet both see the same SOL and token accounts. A PostgreSQL advisory lock, unique held-wallet index, pending submission claim and finalized RPC slot floor govern one database. A false “available” balance can arise in another database while the first has an approved unsigned packet, ambiguous dispatch or unreconciled finalized effect. An RPC balance recheck cannot reveal that reservation. Competing packets may fail with fees, consume the same economic budget, or both settle when funds suffice. Local idempotency cannot recognize independent orders. Cross-environment risk applies separately from Jupiter quota coordination.

The Owner must choose an enforceable acceptance boundary before financial activation:

- Use Development wallets whose signing authority is technically isolated to the Development app. For example, restrict the approved first activation to independently verified non-exported, app-bound embedded wallets if Privy can guarantee the separation. A label of “embedded,” a new DID or a wallet allowlist alone does not supply that guarantee.
- If wallet overlap is permitted, use one Owner-authorized shared reservation and dispatch authority that covers the relevant wallet, spend accounts, finality and outstanding holds in both environments. It must fail closed when partitioned. This requires separately authorized work on the frozen environment. The Development app must not connect to its transaction database.
- Use mutually exclusive financial operation with enforceable shutdown of all superseded enabled deployments and a drain of new admission, outstanding signing windows and ambiguous submissions. The Owner must establish finality or provable expiry/absence before switching. Preserve records and holds through the switch. Any change to the frozen environment requires separate authorization.

Until one boundary is verified and approved, keep both managed and externally signed Development execution disabled. Fixture tests do not attest that a wallet is exclusive on Mainnet.

## Recovery and rollback

Keep the current provider and disable new financial admission first. Stop access to older revisions that could still accept or send orders. Allow authorized reconciliation of existing attempts and preserve unresolved holds until independent finalized evidence or provable safe expiry. After drain, run [disable-login.sql](../db/development-transactions/disable-login.sql) on the same verified direct Development connection and drain remaining database sessions/pool connections. `NOLOGIN` blocks new database logins. An already authenticated connection needs its own drain or termination. If an emergency requires disabling login before reconciliation, retain records and reopen only the approved recovery path.

Remove the Development transaction secret binding after shutdown. Preserve the role grants, enrollment, reviews, intents, seals, checkpoints and receipts for controlled recovery. Keep quota state and credentials in place. The migration is atomic on failure; after a successful commit continue forward with reviewed SQL. Never drop or overwrite durable records as rollback.

## Verification

`bash scripts/check-transaction-postgres.sh tests/development-transaction-postgres.test.mts` exercises a quota-only `neondb` and then a separate full canary schema on a disposable PostgreSQL cluster. It tests a preflight ACL failure, a post-DDL atomic rollback on cross-role default grants, retention of quota state, no enrollment by default, refusal of canary/mismatched genesis, denied privilege escalation and financial reads from the market role. It then verifies exact u64 storage, provenance and receipt requirements, idempotency, concurrent dispatch claim, recovery after failed finalization, scoped history, and rollback with preserved settlements. It verifies the Development SQL refuses the full canary database and the existing canary store still opens with the canary identity. These checks use fixture values and never contact Neon, Solana, Privy, Jupiter or SEC.
