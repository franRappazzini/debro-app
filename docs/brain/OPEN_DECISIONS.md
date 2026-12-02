# Open decisions — do not invent

- Privy is mandatory. The Owner manually merged the [temporary development-only Zod exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) in PR #30, approved email/Google plus Solana-only wallet login and confirmed the configured app is isolated for DeBro development. Use official SDK sessions, refresh, logout and verification only. See [authentication evidence](../evidence/privy-auth/README.md) for current live-test limits. Kit 8.6.0 still does not satisfy Node SDK optional Kit ^5.1.0 peer; authentication tests do not establish wallet/signing compatibility. No Dashboard access by agents, no forced peer workaround, and no client-ID authorization restriction is claimed by SDK 0.42.0 verification.
- Approved production/staging RPC providers, operational alerts, provider error contracts, rate limits and transaction-reconciliation mechanism.
- Staleness thresholds for executable orders, approved production and canary exposure and executable slippage/price-impact ceilings. Set trading cost, user-payable network and effective rent ceilings, treatment of unverifiable cost components, and allowable unexpected debit. C2's offline fixture thresholds do not establish these policies.
- Managed JupiterZ recovery when the finalized transaction signature is unknown. Require an independent discovery and verification procedure before releasing any such hold.
- Exact eligible xStocks Mainnet assets and verified Jupiter route liquidity by mint/side/size/region.
- Mainnet staging canary operator, approved wallets, mints, capital/risk budget, incident procedure and time-bounded authorization.
- Legal and regional launch eligibility and production access controls.
- Future monetization model (explicitly not part of the initial MVP).
- GitHub workflow write-token settings and Orca integration/reviewer capabilities; verify rather than assume them.

No open decision may be filled with an unsafe guess or a tool default that silently authorizes funds.
