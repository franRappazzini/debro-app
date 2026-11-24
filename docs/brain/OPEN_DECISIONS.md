# Open decisions — do not invent

- Privy is mandatory. The Owner authorizes the [temporary development-only Zod exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md), pending manual governance merge before implementation. The prepared SDK graph still requires runtime/hydration and live-session validation; root Kit 8.6.0 does not satisfy Node SDK 0.42.0 optional Kit ^5.1.0 peer. Do not silently force peer compatibility. Use official Privy persistence, refresh, logout and server verification only; confirm isolated app/client/cookie configuration and approved Web2 methods with the Owner. No Dashboard access by agents.
- Approved production/staging RPC providers, operational alerts, provider error contracts, rate limits and transaction-reconciliation mechanism.
- Staleness thresholds for catalog and quotes, price-impact/slippage UI defaults and tests.
- Exact eligible xStocks Mainnet assets and verified Jupiter route liquidity by mint/side/size/region.
- Mainnet staging canary operator, approved wallets, mints, capital/risk budget, incident procedure and time-bounded authorization.
- Legal and regional launch eligibility and production access controls.
- Future monetization model (explicitly not part of the initial MVP).
- GitHub workflow write-token settings and Orca integration/reviewer capabilities; verify rather than assume them.

No open decision may be filled with an unsafe guess or a tool default that silently authorizes funds.
