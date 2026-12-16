# Financial regression red notes

Baseline: draft PR #169 at `56bb2fe93b720aca15b29c067354a3ccf12850ce`.
All files below are new and local only. I changed no production financial code,
existing test file, factory file, git ref, deployment or secret.

Note: this shared worktree also shows concurrent modifications to `.factory/*`,
`db/migrations/0008_canary_consent_provenance.sql`,
`lib/transactions/mainnet-canary.mts`, `tests/canary-review-http.test.mts` and
`tests/jupiter-order-inspection.test.mts` that I did not make and left untouched.
The red run below was repeated against that current tree and still failed 6/6.

## Exact command

```sh
tests/financial-regression/run.sh
```

Equivalent after an ephemeral cluster is running:

```sh
DEBRO_TEST_POSTGRES_SOCKET=<socket-dir> node --test tests/financial-regression/*.test.mts
```

`run.sh` starts its own disposable `initdb`/`pg_ctl` cluster on a Unix socket,
runs the files and removes the cluster. It never reads `.env.local` or the
environment's database credentials.

## Red status (all six fail on the baseline)

```
tests 6
pass 0
fail 6
```

| Test file | Test | Observed red result |
| --- | --- | --- |
| `canary-admission-regression.test.mts` | admission verifies an expired obligation before releasing it | `Missing expected rejection`: `reserveApproved` released a mutated, expired obligation and admitted the next one. |
| `canary-claim-recovery-regression.test.mts` | the signing-to-pending claim binds signer slots to the approved packet | `Missing expected rejection`: `claimSubmission` accepted a signature from a key that is not an approved signer. |
| `canary-claim-recovery-regression.test.mts` | settlement re-verifies the approved recovery snapshot and claimed signature | `true !== false`: `settle` finalized a recovery target whose `originalTransaction` is not the approved packet. |
| `canary-consent-regression.test.mts` | held reads do not trust a mutable approval parent budget over the sealed reservation | `'999999999' !== '1000000'`: `heldAtoms` trusted a mutated `approval.terms.parent.budgetAtoms`. |
| `canary-consent-regression.test.mts` | a release path verifies consent before mutating an expired intent | `{status:'expired', reservation:'released'}` instead of `{status:'prepared', reservation:'held'}` after the read failed verification. |
| `canary-readiness-regression.test.mts` | readiness rejects a runtime that can create triggers on canary reviews | `Missing expected rejection`: `assertCanarySchema` accepted `TRIGGER` on `canary_reviews`. |

## Integration notes for the Sol Critical Builder

- Each file creates its own disposable database, applies migrations `0001`-`0008`
  and enrolls the canary environment, so files are safe to run in parallel.
- `fixtures.mts` is test-only. It builds offline v0 packets and synthetic order
  evidence; no RPC, Jupiter, Privy or Mainnet call is made.
- Suggested fixes are in `canary-storage.mts` / readiness only: verify the sealed
  projection before any expiry or release mutation, scope held sums to verified
  rows, bind claim slots and signatures to `approval.terms.signers` and the
  claimed packet, bind recovery targets to the approved snapshot and claimed
  signature, and reject `TRIGGER`/`REFERENCES` (and column grants) on
  `canary_reviews` in `assertCanarySchema`.
- Expected green after fixes: all six tests pass with the same command. No test
  should be weakened to match current behaviour.
