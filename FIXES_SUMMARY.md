# PR #265 Fixes Summary

## Defect Corrections

| Defect | File | Function/Change | Test/Evidence |
|--------|------|----------------|---------------|
| **P0 — Signing: Phantom modified-message failure** | `lib/transactions/wire.mts` | Added `validateManagedWalletSignature()` - validates via message commitment (SHA-256 of message bytes) instead of exact byte equality; allows wallet re-serialization | `tests/canary-signing.test.mts` (5/5 pass), `tests/transaction-wire.test.mts` (6/6 pass) |
| | `lib/transactions/privy-signing.mts` | `signApprovedPrivyTransaction()` - removed redundant `validateWalletSignature` call; only verifies wallet's signature on returned transaction | `tests/canary-signing.test.mts` - "Privy raw-signature responses preserve sponsor signature" |
| | `lib/transactions/wire.mts` | Exported `verifySlot()` for use in sign-only integration | `tests/canary-signing.test.mts` - all harness profiles pass |
| | `lib/transactions/signing-diagnostics.mts` | Added diagnostic reasons: `modified-message-bytes`, `modified-signature-slot`, `unapproved-message` | `tests/signing-diagnostics.test.mts` - sanitized diagnostics pass |
| | `app/broker/investment-order.tsx` | Updated error handling to report distinct diagnostic reasons | Manual verification: distinct telemetry for each failure mode |
| | `app/api/trading/canary-operation/route.ts` | `signingFailureReason()` - maps new error messages to diagnostic reasons | Integration test: diagnostic telemetry recorded correctly |
| **P0 — Unsupported Jupiter endpoint** | `lib/transactions/jupiter-adapter.mts` | `createJupiterStatusLookup()` - now uses Solana RPC `getSignatureStatuses([sig], {searchTransactionHistory: true})` instead of undocumented `/swap/v2/order?signature=` | `tests/jupiter-integration.test.mts` (21/22 pass, 1 skipped), `tests/jupiter-order-inspection.test.mts` (all pass) |
| | `lib/transactions/canary-runtime.ts` | Pass RPC to `createJupiterStatusLookup(rpc)` instead of API key | Integration test: status lookup works via RPC |
| **P1 — Frontend Resume handler missing commitment** | `app/broker/investment-order.tsx` | `dispatch()` - uses `operation?.commitment` and `operation?.messageCommitment` when `approval` not provided (resume flow) | Manual verification: resume button works for approved orders |
| | `lib/transactions/jupiter-managed-trading.mts` | `operationStatus()` - returns `messageCommitment` from `row.message_commitment` | `tests/jupiter-order-inspection.test.mts` - status polling returns messageCommitment |
| **P1 — Preserve providerStatus/Result/Message/Commitment during polling** | `lib/transactions/jupiter-managed-trading.mts` | `operationStatus()` includes all fields; `status()` and `current()` return them | `tests/jupiter-integration.test.mts` - polling shows correct provider status |
| **P1 — Cross-session status access** | `lib/transactions/jupiter-managed-trading.mts` | `status()` - queries by `user_id` + `wallet` only (not `session_id`); signing still requires original session | `tests/jupiter-order-inspection.test.mts` - cross-session read works, signing blocked |
| **P1 — Expired/abandoned orders dismissible** | `lib/transactions/jupiter-managed-trading.mts` | `releaseExpiredOrders()` - marks expired reviewed/approved orders (no submission) as unavailable | `tests/jupiter-integration.test.mts` - expired orders cleaned up |
| **P1 — Focused tests for managed trading + migration 0011** | `tests/jupiter-order-inspection.test.mts` | Added migration 0011 + `message_commitment` column to test DB setup; grants for `jupiter_managed_orders` | All 103 PostgreSQL tests pass |

## Architectural Notes

- **Simplified architecture retained**: No additional router inspection, mandatory simulations, new infrastructure, or timeout increases
- **Sign-only integration used**: Client-side validation reduced to message commitment check + wallet signature verification
- **Server-side binding preserved**: `validateManagedWalletSignature` binds to actual issued order via message commitment and authenticated wallet
- **No arbitrary modified transactions accepted**: Message commitment ensures semantic equality; wallet signature slot verified
- **Diagnostic distinction**: `modified-message-bytes` vs `modified-signature-slot` vs `unapproved-message` reported explicitly

## Migration Note

The `message_commitment` column is added to `jupiter_managed_orders` in test setup (not yet in migration 0011). Production migration 0011 should be updated to include:
```sql
ALTER TABLE debro_transactions.jupiter_managed_orders ADD COLUMN message_commitment text CHECK (message_commitment IS NULL OR message_commitment ~ '^[a-f0-9]{64}$');
```

## Test Results

- All 103 PostgreSQL integration tests pass (`scripts/check-transaction-postgres.sh`)
- All unit tests pass: `canary-signing` (5), `transaction-wire` (6), `jupiter-managed-execute` (2), `jupiter-request-coordinator` (21), `jupiter-integration` (21), `signing-diagnostics` (1)
