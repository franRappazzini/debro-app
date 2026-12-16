# Open decisions — material Owner choices

Routine implementation, tool selection, provider discovery, testing and PR actions are not open product decisions. Do not escalate them merely because an earlier document listed them as pending.

- [Post-hackathon environment decisions](../GITHUB_WORKFLOW.md#deployment-boundaries), including the scope of Development Preview resources and market-provider entitlement, capacity, attribution and activation.
- Staging/production release providers, operational alerts, monitoring and incident ownership; separately approved risk/exposure limits, execution policies and canary scope.
- Legal and regional eligibility, production access controls and public launch.
- Future monetization, DeBro-funded sponsorship, additional execution providers and new financial capabilities beyond the approved protected-Preview provider-native funding and persistent buy/sell testing (including withdrawals and staging/production deposits).
- Any proposed weakening of the security baseline, access isolation, CI gates or historical financial-record integrity.

Resolved baseline: Privy authentication, xStocks asset identity, CoinGecko market/portfolio data, TradingView charts, Jupiter /order + /execute, durable reconciliation, persistent user-authorized testing on the frozen `gecko-mainnet` branch and provider-native funding of the selected verified wallet under its [existing Privy access policy](../security/GECKO_MAINNET_RUNBOOK.md). These are not new approval requests. Exact executable route availability and implementation defects must be verified and solved within approved boundaries; they are not separate Owner decisions by default.

Do not invent permissions or fill an unresolved financial decision with a tool default. Dependency exceptions are governed by their [specific approved policy](../security/PRIVY_DEVELOPMENT_EXCEPTION.md), not by this file.
