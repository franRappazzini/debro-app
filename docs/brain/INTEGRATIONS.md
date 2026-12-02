# Active integration choices

| Provider | MVP use | Boundary |
| --- | --- | --- |
| Jupiter Swap API V2 | Only approved direct swap execution provider | Mainnet-only. Offline mocked contract tests in development; restricted manual Mainnet staging canaries before production |
| xStocks Public Assets API | Issuer identity, asset status, deployments | Development/Stage APIs are Devnet; Production API is Mainnet; reconcile exact mint, network, Token Program and decimals |
| Privy | Exclusive authentication/session/wallet provider | Official React and Node SDKs through concrete adapters; [temporary development exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) manually merged in PR #30; email/Google/Solana-only wallet login, server checks and official recovery are covered in [authentication evidence](../evidence/privy-auth/README.md); transaction signing remains excluded; the Owner approves wallet-ownership sign-in messages interactively |
| Solana RPC | Token and balance reads, transaction inspection/simulation/finality | RPC cluster and genesis checks; no Devnet/Mainnet mixing |
| TradingView widgets | Informational charts | Not a source for executable prices or settlement evidence |

## `gecko` research market data

CoinGecko Pro is the research market data provider on the `gecko` integration
branch for a static, identity-verified snapshot of 108 Solana Mainnet xStocks. Public Mainnet quotes are kept
separate from the existing Devnet catalog, wallet balances and execution. This
registry is not a trading allowlist. The adapter reads CoinGecko category
metadata, batched mint-specific simple prices and batched token market
statistics. Mint requests use batches of at most 20 with no more than three concurrent upstream requests; batches retain independent cache and failure states. It never substitutes category prices for mint prices. Cache TTLs:
metadata 300 seconds, prices 60 seconds and statistics 300 seconds; last
successful data may be marked stale for up to 15 minutes. The snapshot includes the original six stable IDs and 102 additional assets. Three are classified as stocks, three as ETFs and 102 as unknown; unknowns appear only in All. Issuer deployment and ISIN identity were reconciled by exact mint and mint initialization, token program and decimals checked against a Mainnet RPC on 2026-12-01. The research catalog is not an execution allowlist. Home, Discover, Asset Detail and Global Search share one authenticated market-data query; Mainnet research links carry explicit network context, while portfolio and wallet data remain on Devnet. CoinGecko price-unit
compatibility with Token-2022 Scaled UI Amount semantics remains unverified;
quotes are ineligible for valuation, sizing and execution until verified.
Jupiter market data may replace CoinGecko in a later milestone if API access
expires. This does not change the existing Jupiter execution restrictions.

The authenticated application embeds TradingView's Advanced Chart iframe and also loads the provider bootstrap script in the application document. That third-party script runs with authenticated page privileges; reviewing or isolating it is deferred security work required before live trading, and the iframe alone does not isolate the bootstrap. No CSP relaxation is part of this integration.

## Jupiter transaction invariants
`/order` → independent backend validation/inspection → explicit user-wallet signing → `/execute` → persisted states and on-chain finalized reconciliation. Validate programs, top-level/inner instructions/CPI, accounts, V0 Address Lookup Tables, signer, payer, mint, net economic effects, slippage, price impact, limits and all third-party/network fees. Reject unknown behavior.

**No fee charged by DeBro in initial MVP:** do not implement Jupiter `referralAccount`, `referralFee`, fee accounts, monetization configuration or sponsor fees. The user pays applicable external fees; inspect amounts and payer. Initial guardrails: USD 1,000 per transaction / USD 5,000 per day, backend-enforced; user-editable slippage/impact within approved limits. Solana V0 only.

No direct second liquidity/execution provider, xChange/Jito/escrow, gas sponsorship, or generic provider router for the MVP. Internal routers returned by Jupiter are permitted *only when each concrete transaction passes review*.
