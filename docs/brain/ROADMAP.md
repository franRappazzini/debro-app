# Current delivery priorities

This is a product roadmap, not a mandatory phase process. Verify actual branch/PR state before planning. Completed foundation, authentication, redesign, asset discovery and portfolio evidence remain in Git history and docs/evidence.

1. **Working private Mainnet broker:** finish reliable Buy/Sell through Jupiter /order + /execute, dynamic associated wallets and verified assets, correct fees and gasless handling, automatic safe fallback, accurate spendable balances and durable finalized receipts.
2. **Responsiveness and functional acceptance:** remove unnecessary provider calls and validation duplication, use real provider quotas, measure the actual user flow, and exercise representative buy/sell, failures and recovery. Use Owner-authorized private testing for real trades; agents never sign or move funds.
3. **Release readiness:** separately verify security, operational monitoring, reconciliation, eligibility and resilience for staging and production. Obtain the required Owner activation and release decisions.
4. **Later product scope:** additional funding/withdrawal features, monetization or other features require their own approved product scope.

Deliver the smallest coherent complete outcome; use existing PRs and issues when applicable. No speculative multi-provider architecture, new governance ceremony or mandatory agent stages. Do not promise availability for every market route. Track concrete work in GitHub issues; verify current issue/PR state and required acceptance rather than carrying historical issue-closure instructions here. Staging and main remain manual Owner releases.
