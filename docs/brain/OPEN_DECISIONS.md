# Open decisions — do not invent

- Privy is mandatory. [Phase 1B.1](../spikes/phase-1b1/README.md) resolves React SDK 3.52.1 / Node SDK 0.42.0 peer selection with root Kit 5.5.1 plus nested Kit 8, but upstream Reown/CDP/abitype Zod changes are still required for a clean audit. Do not integrate until those gates and combined SDK TypeScript/runtime/hydration/live-session tests pass. Use official Privy persistence, refresh, logout and server verification only; confirm isolated app/client/cookie configuration and any unsupported behavior with Privy.
- Approved production/staging RPC providers, operational alerts, provider error contracts, rate limits and transaction-reconciliation mechanism.
- Staleness thresholds for catalog and quotes, price-impact/slippage UI defaults and tests.
- Exact eligible xStocks Mainnet assets and verified Jupiter route liquidity by mint/side/size/region.
- Mainnet staging canary operator, approved wallets, mints, capital/risk budget, incident procedure and time-bounded authorization.
- Legal and regional launch eligibility and production access controls.
- Future monetization model (explicitly not part of the initial MVP).
- GitHub workflow write-token settings and Orca integration/reviewer capabilities; verify rather than assume them.

No open decision may be filled with an unsafe guess or a tool default that silently authorizes funds.
