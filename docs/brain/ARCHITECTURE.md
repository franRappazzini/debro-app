# Architecture and environments

## Approved baseline
- Next.js App Router, strict TypeScript, Node.js, Vercel, Neon/PostgreSQL.
- Small **modular monolith**. Keep clear domain boundaries but avoid speculative services, providers and abstraction layers.
- External APIs, credentials, authorization and financial rules are server-side. User-facing data must be labeled as demo, stale, unavailable or live accurately.
- Client-side wallet authorization does not replace backend authentication, intent validation, transaction inspection or on-chain reconciliation.

## Three distinct environments
| Branch | Solana | External behavior | Permissions |
| --- | --- | --- | --- |
| development | Devnet | xStocks Development/Stage Devnet as appropriate; Jupiter deterministic fixtures/mocks only | No transactions to Mainnet |
| staging | Mainnet | xStocks Mainnet data, real Jupiter; separate staging DB/Privy/wallets/secrets | Financial execution **off by default**, per-campaign manual canary approval |
| main | Mainnet | Production systems and keys, strictly isolated from staging | Human Owner production release and trading activation |

**Critical:** The xStocks **Stage API maps to Devnet**; this is unrelated to DeBro's **staging branch on Mainnet**. Never compare a Devnet xStock mint with Jupiter Mainnet routes.

Validate trusted Solana RPC cluster/genesis identity, exact token mint, decimals and program on the server. Misconfigured endpoints, stale quotes and unexplained token effects must fail closed. No production or real-money deploys triggered by agents; owner manages domains/releases.

Development may test Solana-native modules and deterministic Jupiter response/transaction fixtures; **it cannot establish Jupiter real execution compatibility**. Live route coverage, signing and settlement must be approved and demonstrated separately on Mainnet staging with limited funds, monitoring and reconciliation.
