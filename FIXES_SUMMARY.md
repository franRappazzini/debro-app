# PR #265 Fixes Summary

## Defect Corrections

| Defect | File | Change | Verification |
|--------|------|--------|--------------|
| **P0 — Migration mismatch** | `db/migrations/0011_jupiter_managed_orders.sql` | Added the `message_commitment` column (64-hex check) that the managed service already selects and updates | PostgreSQL suite applies the real migration with no test-only `ALTER TABLE` |
| | `lib/transactions/canary-storage.mts` | Schema readiness also requires the `message_commitment` column | Runtime schema check on disposable PostgreSQL |
| **P0 — Review → Buy contract** | `lib/transactions/jupiter-managed-trading.mts` | Managed review returns an explicit `managed: true` discriminator | Focused managed service test |
| | `app/broker/investment-order.tsx` | Dispatch skips the legacy approve service for managed reviews | `tests/investment-order-review-path.test.mjs` uses the actual managed review shape (no fabricated `messageCommitment`/`approval`) |
| **P0 — Signing evidence** | `lib/transactions/wire.mts` | `validateManagedWalletSignature` verifies the stored commitment of the issued order, requires identical message bytes, and reports `changed-transaction-message` vs `changed-signature-slot` separately | `tests/transaction-wire.test.mts`, managed integration test |
| | `lib/transactions/privy-signing.mts` | Keeps the original packet and takes only the wallet's verified signature; a changed message is rejected, other wallet-mutated slots cannot replace sponsor signatures | `tests/canary-signing.test.mts`, `tests/transaction-wire.test.mts` |
| | `lib/transactions/jupiter-managed-trading.mts` | Submit maps validation failures to precise signing reasons instead of one generic rejection | Managed integration test asserts `modified-message-bytes` |
| **P1 — Polling state** | `app/broker/investment-order.tsx` | Polling merges `commitment`, `messageCommitment`, `providerStatus`, `providerResult` and `providerMessage` into the existing operation | `tests/investment-order-review-path.test.mjs` |
| **P1 — Cross-session discovery** | `lib/transactions/jupiter-managed-trading.mts` | `current()` and dismissal are owner+wallet scoped; signing/submission remain session-bound and `canResumeSigning` reflects the current session | Managed integration test |
| **P1 — Recovered amounts** | `lib/transactions/jupiter-adapter.mts` | RPC status lookup returns signature/slot only; it no longer fabricates `inputAtoms`/`outputAtoms` of zero | Managed integration test asserts unknown amounts stay absent |
| **P1 — Abandoned orders** | `lib/transactions/jupiter-managed-trading.mts`, `app/api/trading/canary-operation/route.ts`, `app/broker/investment-order.tsx` | Unsubmitted abandoned orders can be dismissed; submitted orders are never touched | Managed integration test |

## Signing Boundary

`signApprovedPrivyTransaction` does not accept a different message serialization. The wallet
signature covers the exact serialized message, so the returned message must be byte-identical
to the approved one. Only the wallet's own signature slot is taken from the response; all other
original slots are preserved. The earlier SHA-256 comparison of the same raw bytes did not
resolve Phantom's serialization differences and is not claimed to do so.

## Test Results

- `bash scripts/check-transaction-postgres.sh`: 104/104 PostgreSQL tests pass
- `npm test`: 838 pass, 38 skipped (PostgreSQL-dependent without a local cluster)
- `npm run typecheck` and `npm run lint` pass
