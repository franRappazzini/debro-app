# DeBro App

**Solana Program:** [DeBro Direct](https://github.com/franRappazzini/debro-direct)

DeBro is a decentralized investment platform designed to make investing in tokenized assets simple, accessible and intuitive. It combines a familiar, broker-like user experience with Solana-based infrastructure for transparent, self-custodial markets.

This repository is the DeBro application: the Next.js frontend and application backend. The Dev3 hackathon build includes:

- Privy authentication with Solana wallet integration.
- Asset discovery and tokenized stocks from the official xStocks Stage API.
- Home and Portfolio views with wallet-linked balances.
- The DeBro Demo market with a live order book on Solana Devnet.
- Buy and sell limit orders with on-chain execution through DeBro Direct.
- A demo-token faucet on Solana Devnet.

The xStocks catalog is informational: it provides issuer metadata and reference pricing, while its detail pages do not place trades. Executable trading happens in the fictional DeBro Demo market, which uses demonstration assets and the DeBro Direct program.

## Live demo

https://dev3.debro.finance

Sign in with Privy, claim demo funds from the faucet and trade on the DeBro Demo market against the live Solana Devnet deployment.

## Deployment

| Item | Address |
| --- | --- |
| Network | Solana Devnet |
| DeBro Direct Program ID | [`debNap92avBR7XyNqzy59U78UsE62bjzcAThWRwFvRk`](https://explorer.solana.com/address/debNap92avBR7XyNqzy59U78UsE62bjzcAThWRwFvRk?cluster=devnet) |
| Market PDA | `976z3xF7CaYHm5ayY1sPSVDKH8RS48jAji12sGdeq3e8` |
| dSTOCK mint | `6mgRpCZpjBCdRYuuqDCNgbm9MoUS6h9iY7Tw3n8tw5Tb` |
| dUSDC mint | `GiuSvgAHzSYgP7HVFSpqYcCbCDkChLs9d3KMi4pbkWe2` |

The Program ID link opens the program in Solana Explorer on Devnet. dSTOCK and dUSDC are fictional demonstration assets with no real-world backing.

## Requirements

- Node.js 26.x.
- npm.
- Privy credentials and a Solana Devnet RPC configuration for live local functionality.

The verified variable names are `NEXT_PUBLIC_PRIVY_APP_ID`, `NEXT_PUBLIC_PRIVY_CLIENT_ID`, `PRIVY_APP_SECRET` (server-side), `NEXT_PUBLIC_SOLANA_DEVNET_RPC_URL` and `NEXT_PUBLIC_SOLANA_DEVNET_WS_URL`. Faucet, database and distributor settings are listed in `.env.example`.

## Run locally

```bash
git clone https://github.com/franRappazzini/debro-app.git
cd debro-app
npm ci
npm run dev
```

Open http://localhost:3000.

Copy `.env.example` to your local environment file and fill in real values; the placeholder endpoints are intentionally non-routable. Plain local startup renders the interface, but authentication, trading and faucet distribution require valid Privy credentials, a reachable Devnet RPC endpoint and server-side secrets. Never commit secrets or private keys.

## Tests and quality checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Some PostgreSQL integration tests require a separate disposable test database and are exercised by CI.

## Tech stack

Next.js, TypeScript, Solana, Privy, xStocks, DeBro Direct, Neon/PostgreSQL and Vercel.

## Documentation

- [DeBro Brain index](docs/brain/README.md) — product context, architecture and integrations.
- [Security rules](docs/security/SECURITY_RULES.md) — operating constraints and data-handling policy.
- [DeBro Direct integration](docs/debro-direct/README.md) — Devnet SDK, trading and faucet notes.
- [xStocks evidence](docs/evidence/xstocks/README.md) — catalog data, API limitations and verification.
