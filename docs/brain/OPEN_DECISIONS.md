# Open decisions — do not invent

- Privy integration remains gated: [Phase 1B](../spikes/phase-1b/README.md) tested Node SDK 0.42.0 with Next 16.4.6 / React 19.3.0 / Node 26.13.1 in isolation. Latest React SDK 3.52.0 has high dependency findings and the combined SDK pair fails peer resolution. Resolve those gates before browser hydration/live session tests; choose cookie setup, refresh/revocation strategy and isolated app/client configuration explicitly. Login-first and adapter boundaries are approved in [ARCHITECTURE.md](ARCHITECTURE.md).
- Approved production/staging RPC providers, operational alerts, provider error contracts, rate limits and transaction-reconciliation mechanism.
- Staleness thresholds for catalog and quotes, price-impact/slippage UI defaults and tests.
- Exact eligible xStocks Mainnet assets and verified Jupiter route liquidity by mint/side/size/region.
- Mainnet staging canary operator, approved wallets, mints, capital/risk budget, incident procedure and time-bounded authorization.
- Legal and regional launch eligibility and production access controls.
- Future monetization model (explicitly not part of the initial MVP).
- GitHub workflow write-token settings and Orca integration/reviewer capabilities; verify rather than assume them.

No open decision may be filled with an unsafe guess or a tool default that silently authorizes funds.
