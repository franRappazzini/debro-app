# Development Jupiter admission and activation hold

[#329](https://github.com/franRappazzini/debro-app/issues/329) prepares local pacing for the isolated Development Mainnet Preview. The Owner confirmed that the Development and frozen gecko-mainnet keys belong to the same Free organization, and the dashboard reports one request every two seconds. The public Free-plan table describes 60 requests per 60-second sliding window per organization, and gateway rules can impose narrower caps. Use 30 admissions per sliding minute and at least 2,000 ms between requests for Development preparation. Confirm the effective pacing and allocation before use. [Jupiter rate limits](https://developers.jup.ag/docs/portal/rate-limits)

## Call paths and control points

| Path | Current behavior | Development disposition |
| --- | --- | --- |
| Authenticated indicative quote, `/api/trading/quote` | Outside canary composition, the default quote loader reads `JUPITER_API_KEY` and uses an instance-local order GET limiter. A populated key can make this path reach Jupiter even with trading switched off. | The standalone transport holds Development order and build GETs before credential lookup, admission or fetch. The separately composed Development trading runtime requires an approved allocation bound to the exact Preview. First-party gecko-mainnet Preview and Main Production selection remain as before. |
| Price V3, Tokens V2 and reference prices | The web adapter uses optional admission for each GET and an in-memory observation cache. CoinGecko remains the default. | A Development key and a coordinator alone cannot dispatch. The web-only Jupiter selection requires the approved allocation and restricted pooled login. The shared API keeps CoinGecko. |
| Canary order, build and diagnostic GETs | The canary positively selects the exact gecko-mainnet Preview, uses its dedicated key, and coordinates under `gecko-mainnet:main` in its own database, with a 30/minute local default. Public indicative and diagnostic calls use optional admission. | The canary's configured capacity, provider binding and role are preserved. |
| Swap V2 execute | Only the canary composition binds live execute. The app claims and durably records dispatch first, handles 429 as ambiguous and reconciles independently. | Jupiter documents an organization-level execute bucket separate from the main GET bucket. Confirm effective access, caps and applicable firewall rules before future Development activation. Keep execute headers out of main-bucket state and preserve single dispatch and reconciliation. [Bucket semantics](https://developers.jup.ag/docs/portal/rate-limits#buckets) |

A local or metadata-free context with a generic key cannot issue real requests through these transports or the legacy diagnostic CLI. Use injected offline fixture transports for local validation. Any authorized future live Development evidence uses the private attested path in [#330](https://github.com/franRappazzini/debro-app/issues/330).

Earlier immutable Preview revisions can still have their original configuration. If those revisions have an effective Development key and remain reachable, the Owner needs to establish that they cannot send traffic before relying on the hold. Editing a variable for future deployments does not disable old snapshots.

## Prepared admission

Reuse the [existing 0007 table](../db/migrations/0007_jupiter_main_quota.sql), restricted market role and pinned pooled URL after [runtime identity and ACL verification](development-market-persistence.md). The [Development coordinator](../lib/transactions/jupiter-postgres-quota.mts) shares the `development:main` row across every Development instance. It samples the database clock after locking and keeps the more restrictive limit when a valid header indicates a smaller bucket. The row stores anonymous admission and lease state only.

- Admit one main-bucket request at a time and start the 2,000 ms delay when its release is recorded. Using completion plus the delay covers requests delayed after admission. A lost release holds the slot until the bounded lease expires and the spacing elapses, then permits a conservative recovery probe. Jupiter remains authoritative for arrival times and outside consumers.
- At capacity 30, optional traffic can use at most 24 admissions in the shared sliding minute. The remaining six positions are available to interactive trading subject to pacing, cooldown and actual provider allowance. An interactive caller deferred briefly by pacing, provider cooldown or the sliding window gets first opportunity at the next slot. Abandoned demand expires within a GET deadline.
- Shed deferred optional refreshes and serve usable cache observations or unavailable fields. A cold peer can repeat the same request on a later eligible refresh and shares the same limiter. Cancellation before admission consumes no call. After admission preserve the debit if dispatch is uncertain. A store error leaves the upstream operation unavailable.
- Honor the later applicable valid `Retry-After` and reset deadlines on 429 across instances. A reset permits a single probe and missing headers grant no credit. Retrying an idempotent release only persists state. The optional transport sheds local deferral immediately and stops after a 429. Its one bounded transient retry needs new admission. The existing interactive transport waits only within the original GET deadline. [Rate-limit headers](https://developers.jup.ag/docs/portal/rate-limits#rate-limit-headers)

The server-only composition opens the pooled quota login only for a first-party Development Preview with a matching enabled capability and its dedicated Owner verification key. Market-only activation uses the exact Mainnet mint registry and can leave wallet reads disabled. Trading additionally requires wallet reads. The composition verifies the pinned TLS connection and effective role privileges before reading allocation policy or admitting requests. The runtime role check permits an isolated transaction schema after migration only if the market role still has no access to it. The private quota-only attestation keeps its stricter empty-schema check. Standalone quote and optional GET paths cannot replace this composition.

## Request and delay model

A complete cold 110-mint pass costs up to three Price and two Tokens GETs without retries. If sequentially admitted with an empty bucket, the fifth request can start no sooner than eight seconds after the first, plus elapsed time for the first four responses and releases. A cold two-request detail pass has a two-second minimum gap plus first-request time. The optional cache does not wait to complete a paced full pass in one web request. It can present partial observations and resume on an eligible refresh. A warm cache hit costs zero calls. Independent cold caches can duplicate reads. The modeled lower bounds and the earlier unpaced browser fixture do not predict live page latency. [Fixture request counts](evidence/jupiter-web-migration-audit.md)

An interactive request may wait for the current operation and the subsequent two-second gap, or receive a deferral when that wait or bucket pressure exceeds the existing deadline. Six reserved admissions can still require at least ten seconds from the first to the sixth start. A valid 429 cooldown, a lost release or a full window can delay much longer. Measure live latency only with the required rights and approval.

## Owner decision before traffic

The two keys belong to one Free organization. Development steady-state activation requires verified retirement and drain of competing access after the hackathon winners are announced. A separately authorized exclusive and drained window permits only the bounded private validation pass in #330. Keep normal traffic held during that pass.

1. Inventory all organization keys, consumers, jobs, scheduled tasks, monitoring, quotes, optional reads, aliases and immutable Preview deployments. Verify the Owner can stop dispatch at the deployment or provider boundary. Retire all competing access before steady-state activation. Disable new intake, drain in-flight requests and preserve unresolved submissions for reconciliation without redispatch.
2. After the last eligible request, wait at least the confirmed full allocation window and any later provider cooldown. Confirm the effective organization cap, pacing, endpoint entitlements and applicable usage, co-display, cache and reporting rights. Complete exact Preview attestation and currency-specific coverage and basis checks.
3. A later separately authorized Owner rollout may bind `DEBRO_DEVELOPMENT_JUPITER_OWNER_PUBLIC_KEY` only to Development Preview. Use the base64url-encoded DER SPKI of an offline Ed25519 signing key dedicated to this allocation. The signing key never enters Vercel or Neon. Compare the exact reviewed SHA, assigned project/deployment IDs and independently attested pooled host for the actual deployment. A replacement deployment needs new approval.
4. After attesting the target and confirming retirement and drain, the Owner signs the exact UTF-8 JSON payload below with Ed25519. Encode the signed bytes as `payload` and the signature as `signature`, each unpadded base64url. Use the exact current Development server credential's SHA-256 hex fingerprint, computed privately, and use Unix milliseconds. Approvals expire no later than 24 hours from issuance. Mark a capability true only when individually approved. Reference-cost presentation also requires an explicit selection. Do not share the key fingerprint or grant in reports.

   ```json
   {
     "purpose": "debro-development-jupiter-allocation/v1",
     "projectId": "<attested Vercel project ID>",
     "deploymentId": "<attested Vercel deployment ID>",
     "revision": "<attested full Git SHA>",
     "pooledHost": "<attested Development pooled host>",
     "keyFingerprint": "<SHA-256 hex>",
     "issuedAt": 0,
     "expiresAt": 0,
     "evidence": "attested-retirement-and-drain",
     "market": true,
     "trading": false,
     "referenceCosts": false
   }
   ```

5. After separate authorization for that operator write, store the signed envelope as `state` under `development:approval` in the existing `debro_transactions.jupiter_main_quota` table on the pinned Development endpoint. Use a parameterized insert or state-only update. This scope authorizes Jupiter use only. The runtime reads it with its existing column-level SELECT permission and cannot issue a grant without the offline signing key. Ordinary quota updates still touch only `development:main`. Neither attestation nor acceptance uses this scope for diagnostic replay or data. No schema change or separate service is required. Keep the slot empty during preparation and initial hosted attestation.

The approval is checked at most five seconds apart by active instances and otherwise expires locally. To revoke, block provider/ingress access to old revisions immediately and have the authorized operator set the approval state to an empty JSON object. Wait for in-flight traffic and cooldown. A branch alias change or environment-variable edit alone leaves old immutable deployment snapshots reachable. A copied, still-valid grant for the same deployment and key could be restored by an actor holding the quota login, so clearing the row is not an independent egress control. CoinGecko rollback does not alter journal or quota history.

Use a server credential limited to Price and Tokens for read-only market validation where applicable. A future trade credential requires privileges for the actual Swap V2 order, build and managed execute requests it uses. Jupiter's broad Swap product permission can also cover `/tx/v1/submit`. Confirm support for narrower gateway rules if needed and keep DeBro's existing submission path. Verify current key permissions privately. The xStocks 403 remains an issuer access boundary. [Jupiter key scopes](https://developers.jup.ag/docs/portal/api-keys#permissions)

Keep live Development candidate market and trade traffic on hold until an enforceable allocation, applicable rights, environment attestation and per-capability authorization are recorded. Approvals for an exact bounded read-only validation pass, market activation and trading remain separate. For failure or rollback, keep or restore CoinGecko, disable optional reads first and stop new trade intake when required. Check old revision traffic, allow the bucket and cooldown to drain, and retain quota rows, reservations and records for recovery.

## Offline verification

```sh
node --test tests/development-jupiter-admission.test.mts tests/jupiter-request-coordinator.test.mts tests/jupiter-optional-get.test.mts tests/web-market-migration-budget.test.mts
bash scripts/check-transaction-postgres.sh tests/development-jupiter-admission.test.mts
```

The disposable PostgreSQL test starts from 0007 and uses column-level quota grants with two independent sessions. It covers concurrent first admission, cross-session post-release spacing and cooldown. Deterministic fixtures verify sliding-window and reserve limits, priority, clock rollback, cancellation, orphan recovery, missing headers, cold/warm/stale cache and blocked transport with an apparent activation flag. The authenticated quote-handler fixture verifies the fallback fails with zero provider dispatches. Canary and generic coordinator regression fixtures cover preserved GET behavior. These checks establish repository behavior only.
