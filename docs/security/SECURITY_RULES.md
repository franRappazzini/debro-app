# Security baseline — non-negotiable

- **No Mainnet financial activity from development.** Solana Devnet app checks and Jupiter fixtures are not evidence of live Jupiter settlement. Owner-authorized read-only diagnostics in isolated scopes do not authorize signing or submission. Jupiter operates only on Mainnet.
- **Staging Mainnet is financially real:** no trading enabled by default. A human approves the isolated wallet, funded exposure, permitted assets, time window and monitoring for each canary. Staging and production have separate databases, Privy projects, credentials and wallets.
- No agents may promote to `staging`, push/merge to `main`, deploy, set public domains, enable transactions or use production secrets on their own, even when GitHub has no enforced branch protections.
- The private repo, PRs, logs and prompts must contain no private keys, account credentials, session tokens or sensitive user records.
- Authentication != permission to sign. Verify Privy sessions/wallet association and the user's authorization for the exact operation.
- Inspect every Jupiter transaction and check the exact intent, mint, chain, approved programs, relevant top-level and inner instructions/CPI, V0 ALTs, signers, payer, accounts, fee/priority/rent amounts, authority changes and input/output effects. Independently verify protected-wallet effects and bind the exact reviewed packet and authorized economic constraints through finality. Use documented provider contracts and observed evidence; do not reproduce downstream liquidity routing or require unrelated internal instruction semantics when the protected effects and authorization can be established independently. Unknown authorization or unexplained protected effects fail closed. Never sign opaque or mismatched instructions.
- Enforce amount/daily limits, idempotency, freshness and durable reconciliation. HTTP success or RPC submission is not finalized on-chain execution.
- DeBro has no referral account, referral fee, sponsorship or own commission in initial MVP; validate third-party and network fees.
- Run code, dependency and secret checks; no bypass of high/critical findings or removal of CI controls without a separate human decision. Verify the affected trust boundaries and meaningful negative cases before enabling identity, signing or financial functionality. Use realistic integrated fixtures and disposable databases; do not invent additional policies or redundant controls without a concrete risk.

## Temporary Privy exception

The Human Owner has explicitly authorized the narrowly scoped [Privy Zod exception](PRIVY_DEVELOPMENT_EXCEPTION.md). The same exception covers the explicitly protected Owner-only gecko-mainnet Preview after manual governance review. All other findings and staging and production controls retain their existing requirements. The governance PR requires Owner review and manual merge before authentication implementation begins.
