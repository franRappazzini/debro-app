# Active integration choices

| Provider | MVP use | Boundary |
| --- | --- | --- |
| Jupiter Swap API V2 | Only approved direct swap execution provider | Mainnet-only. Offline mocked contract tests in development; restricted manual Mainnet staging canaries before production |
| xStocks Public Assets API | Issuer identity, asset status, deployments | Development/Stage APIs are Devnet; Production API is Mainnet; reconcile exact mint, network, Token Program and decimals |
| Privy | Exclusive authentication/session/wallet provider | Official React and Node SDKs through concrete adapters; [temporary development exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) manually merged in PR #30; email/Google/Solana-only wallet login, server checks and official recovery are covered in [authentication evidence](../evidence/privy-auth/README.md); transaction signing remains excluded; the Owner approves wallet-ownership sign-in messages interactively |
| Solana RPC | Token and balance reads, transaction inspection/simulation/finality | RPC cluster and genesis checks; no Devnet/Mainnet mixing |
| TradingView widgets | Informational charts | Not a source for executable prices or settlement evidence |

The authenticated application embeds TradingView's Advanced Chart iframe and also loads the provider bootstrap script in the application document. That third-party script runs with authenticated page privileges; reviewing or isolating it is deferred security work required before live trading, and the iframe alone does not isolate the bootstrap. No CSP relaxation is part of this integration.

## Jupiter transaction invariants
`/order` → independent backend validation/inspection → explicit user-wallet signing → `/execute` → persisted states and on-chain finalized reconciliation. Validate programs, top-level/inner instructions/CPI, accounts, V0 Address Lookup Tables, signer, payer, mint, net economic effects, slippage, price impact, limits and all third-party/network fees. Reject unknown behavior.

**No fee charged by DeBro in initial MVP:** do not implement Jupiter `referralAccount`, `referralFee`, fee accounts, monetization configuration or sponsor fees. The user pays applicable external fees; inspect amounts and payer. Initial guardrails: USD 1,000 per transaction / USD 5,000 per day, backend-enforced; user-editable slippage/impact within approved limits. Solana V0 only.

No direct second liquidity/execution provider, xChange/Jito/escrow, gas sponsorship, or generic provider router for the MVP. Internal routers returned by Jupiter are permitted *only when each concrete transaction passes review*.
