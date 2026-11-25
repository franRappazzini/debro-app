# Security baseline — non-negotiable

- **No Mainnet activity from development.** Solana Devnet app checks and Jupiter fixtures are not evidence of live Jupiter settlement. Jupiter operates only on Mainnet.
- **Staging Mainnet is financially real:** no trading enabled by default. A human approves the isolated wallet, funded exposure, permitted assets, time window and monitoring for each canary. Staging and production have separate databases, Privy projects, credentials and wallets.
- No agents may promote to `staging`, push/merge to `main`, deploy, set public domains, enable transactions or use production secrets on their own, even when GitHub has no enforced branch protections.
- The private repo, PRs, logs and prompts must contain no private keys, account credentials, session tokens or sensitive user records.
- Authentication != permission to sign. Verify Privy sessions/wallet association and the user's authorization for the exact operation.
- Inspect every Jupiter transaction and check the exact intent, mint, chain, programs, instructions/CPI, V0 ALTs, signers, payer, accounts, fee/priority/rent amounts, authority changes and input/output effects. Never sign opaque or mismatched instructions.
- Enforce amount/daily limits, idempotency, freshness and durable reconciliation. HTTP success or RPC submission is not finalized on-chain execution.
- DeBro has no referral account, referral fee, sponsorship or own commission in initial MVP; validate third-party and network fees.
- Run code, dependency and secret checks; no bypass of high/critical findings or removal of CI controls without a separate human decision. Introduce full topic-specific tests/policies before identity, signing or financial functionality.

## Temporary Privy dependency exception

The Human Owner has explicitly authorized the narrowly scoped [Privy Zod exception](PRIVY_DEVELOPMENT_EXCEPTION.md) for explicitly authorized `development` and isolated `dev3` fictional-token Devnet hackathon CI contexts. It does not waive other findings, authentication validation, or any staging, production, Mainnet, or real-asset control. Governance changes require Owner review and manual merge.
