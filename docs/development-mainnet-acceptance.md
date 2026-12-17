# Development Mainnet acceptance

Use this matrix for [#342](https://github.com/franRappazzini/debro-app/issues/342). The current Development flags are false and the transaction schema awaits separate authorization and application. A passing offline run provides implementation evidence. The Owner records hosted verdicts independently on the actual Development Preview and keeps this issue open until every required phase has a verdict.

## Offline evidence

1. Verify the candidate full Git SHA, branch ancestry and all dependency PR heads. Run required CI and obtain independent exact-head reviews under [#317](https://github.com/franRappazzini/debro-app/pull/317). Verify the candidate build and the combined integration checkout. Use only fixtures and disposable PostgreSQL. Preserve the scoped Privy Zod exception, shared APIs, TradingView and EDGAR.
2. Run the backend suite in a clean checkout with the repository's Node version, installed dependencies, and local PostgreSQL binaries in `PATH`.

   ```sh
   node scripts/check-development-mainnet-offline.mjs --backend-only
   ```

3. For the complete fixture pass, supply the absolute paths to a locally installed Playwright module and Chrome or Chromium executable.

   ```sh
   node scripts/check-development-mainnet-offline.mjs --browser /absolute/playwright/index.mjs /absolute/chrome
   ```

   The runner starts each PostgreSQL fixture with a fresh local Unix-socket cluster. The quota and journal fixtures create the same role name and must have separate clusters. The browser runner uses temporary production builds, local test credentials, and upstream interception. The wallet-read fixture checks exact balances, scope, switch/logout and lack of financial actions. The portfolio/market fixture exercises source and fallback, scoped refresh and native SOL fees. Extend the existing [investment browser harness](../scripts/check-investment-browser.mjs) on a loopback test server for any admitted route that requires additional buy/sell UI coverage. The backend-only option omits browser evidence.

## Hosted matrix

For each phase use the immutable generated Development Preview URL and compare first-party Git provenance, full SHA and Vercel project/deployment IDs against the reviewed source. Confirm the Privy app/client and allowed origins, canonical RPC pin and Mainnet genesis, and the Development Neon branch and expected endpoint pins independently. Re-attest a replacement deployment or configuration change. Treat a revoked approval, lost exclusivity, stale evidence or binding mismatch as a hold.

| Phase | Required prior evidence and distinct Owner approval | Hosted acceptance evidence |
| --- | --- | --- |
| Flags off | Reviewed exact-runtime mechanism and its invocation approval under [#330](https://github.com/franRappazzini/debro-app/issues/330). Confirm the Preview remains quota-only before probing. | Read-only verdict on the deployed server. Verify both quota URLs under hostname-verified TLS, exact role and restricted ACL, dedicated Privy and RPC genesis, and the three capabilities off. Confirm old keyed revisions cannot reach Jupiter. |
| Wallet reads | Authorize the wallet-read flag alone and attest the new exact snapshot. Keep market and financial flags false. | Real Development Privy login on Mainnet, explicitly selected and associated wallet, exact finalized amounts, scoped refresh and responsive layouts. Exercise wallet change, logout, stale session and wrong association/app using authorized private identities and normal authentication controls. Verify that signing, transfers and trades remain unavailable. |
| Jupiter validation and market cutover | Confirm written rights, exact endpoint entitlements, and an explicitly approved exclusive window with traffic drained for the bounded validation pass. For continuing traffic, independently verify retirement and drain of the competing organization traffic after the hackathon. Record cutover authorization separately. [#339](https://github.com/franRappazzini/debro-app/issues/339) | Run the [bounded validation](development-mainnet-validation.md) only on its attested compatible schema. Confirm exact-mint coverage, observation freshness and raw/scaled basis, including any scheduled multiplier. Verify pacing, reserve, shared cooldown and absence of stale keyed traffic. Verify web binding, unaffected shared APIs, CoinGecko rollback, and native SOL fee display when USD conversion is unavailable. Keep trading held. |
| Split-role storage | Approve the transaction SQL only after quota-only evidence. Use the verified direct endpoint with review, enrollment and restricted login authorized separately. [#337](https://github.com/franRappazzini/debro-app/issues/337) | Attest the new Preview and verify both roles, least privilege, isolated Privy enrollment, provenance, append-only receipts, no EDGAR/admin/canary access and recovery-only behavior. Keep trading off during storage verification. |
| Wallet handover and financial policy | Verify stopped legacy financial intake and dispatch, all effective old signing windows and unresolved attempts, and the canonical finalized floor independently from Jupiter retirement. Approve the applicable access, wallets, assets, exposure, duration, monitoring and recovery boundaries. [#336](https://github.com/franRappazzini/debro-app/issues/336) · [#338](https://github.com/franRappazzini/debro-app/issues/338) | Record sanitized handover and recovery verdicts. Stop here while the Development financial prohibition is in force or any policy choice or evidence remains unresolved. A flag cannot supply the approval. |
| Owner-operated buy/sell | Manually integrate [#340](https://github.com/franRappazzini/debro-app/issues/340) and [#341](https://github.com/franRappazzini/debro-app/issues/341) after approved dependencies. Authorize each admitted wallet class and live operation on the exact revision. | Owner or explicitly authorized human user initiates the approved buy and sell cases. For the managed path review the executable `/order` and verify the exact signed packet uses the authorized `/execute` claim. For the external path review the existing `/build` packet and verified exact user-signed submission. Exercise only enabled routes. Keep malformed, duplicate, timeout, ambiguous response and 429 cases in fixtures. |

For each approved trade, check selected wallet, verified asset/mint and direction, exact input debit and enforceable output minimum, explicit consent, quote/slippage/fee disclosure and expiry, packet identity, single dispatch and finalized effects. Verify the append-only receipt in the embedded consent journal or the terminal settlement record in the existing external-build journal, as applicable. Check reservation release and scoped refresh after finalization. A lost response, provider success or unverified signature is neither settlement nor safe expiry. Keep the unresolved hold until the existing authorized reconciliation path can establish a disposition.

## Exact revision gap at activation

[#330](https://github.com/franRappazzini/debro-app/issues/330) covers the quota-only schema with wallet reads off or wallet reads alone. It rejects market/trading flags and an expanded database schema. A staging step with a capability switch on and the signed activation grant absent must stay held. Before any grant or live validation on that snapshot, review and approve a separate exact-runtime phase that can attest the immutable held deployment with those switches and the applicable database profile, including the split roles after transaction migration. Verify the held state and zero provider dispatch along with the first-party revision, Privy/RPC pins, and effective database identity and grants. An earlier flags-off verdict belongs to its earlier deployment.

Record the later grant for only the deployment that passed that phase. If changing the grant, flags or bindings creates another deployment, keep it held and require fresh evidence for its actual deployment ID and SHA before traffic. Leave the affected phase open until the reviewed verifier and exact evidence exist.

## Evidence and rollback

- Record only phase, revision/deployment identity, UTC time, operator approval reference, sanitized verdict and next action in private evidence. Record corresponding sanitized verdicts on the issue. Keep actual wallets, signatures, credential references, endpoint values, provider payloads and transaction records out of GitHub.
- Stop new review, approval, signing and dispatch first. Block still-enabled old revisions and disable Jupiter market admission where relevant. Restore the reviewed CoinGecko or wallet-only binding. Check shared API and native SOL fee fallback.
- Keep authorized operation recovery until finalized or provably expired and absent. Preserve reservations, receipts and unresolved holds. Drain remaining database sessions before disabling the restricted login. Follow the [transaction persistence runbook](development-mainnet-transaction-persistence.md) and [market rollback runbook](jupiter-web-cutover.md). No rollback deletes data or replays a transaction.
- Recheck the actual fallback deployment and capabilities. The Owner makes the final decision on the exact evidence. Keep any incomplete hosted acceptance open.
