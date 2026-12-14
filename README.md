# DeBro

**Invest in tokenized stocks and ETFs on Solana.**

DeBro is a decentralized broker that brings the familiar experience of an investment platform to on-chain markets. Its goal is to make investing in tokenized real-world assets more accessible, combining market discovery, company research, portfolio tracking and user-authorized trading in one application.

Built for the CoinGecko × Solana Hackathon.

**[Hackathon app](https://app.debro.finance)** (submission domain, pending activation) · [Current Mainnet preview](https://gecko-mainnet.debro.finance) · [Website](https://debro.finance) · [Learn](https://debro.finance/learn)

## What you can do

- Sign in with email, Google or a supported Solana wallet.
- Discover tokenized stocks and ETFs, explore market prices and charts, and research supported companies.
- Review, buy and sell supported assets using your own Solana wallet.
- Track holdings, valuations and transaction history in a unified portfolio.
- Deposit and transfer supported funds through the available wallet flows.

## How it works

| Integration | Role |
| --- | --- |
| CoinGecko | Market data, asset discovery, indicative pricing and indexed portfolio data on Solana. |
| xStocks | Tokenized stock and ETF identities and verified mint mappings. |
| Jupiter | Swap routing and transaction construction through Swap API V2, with managed execution for embedded wallets and RPC submission for external wallets. |
| Privy | Authentication, embedded wallets and external wallet connections. |
| Solana | On-chain assets, verified balances and finalized transaction settlement. |
| SEC EDGAR | Financial statements and corporate filings for supported issuers. |
| TradingView | Interactive market charts. |

CoinGecko data powers the investment discovery and portfolio experience. Executable balances and transaction settlement are verified independently on Solana, while every trade requires explicit user authorization. DeBro does not charge its own trading commission in this MVP; network and provider fees may apply.

## Try the MVP

Open the hosted app, sign in, select a wallet and explore Discover or Portfolio. To try a trade, fund your selected wallet with supported assets, open an asset, enter an amount and review the order before signing.

**Mainnet beta:** transactions use real assets and funds. Market prices are indicative, trading availability depends on liquidity and wallet eligibility, and successful submission is not the same as finalized settlement. Browsing and research do not require funding a wallet.

## Local development

Requirements: Node.js 26.x, npm and Git.

```bash
git clone https://github.com/franRappazzini/debro-app.git
cd debro-app
git checkout gecko-mainnet
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

The app uses Next.js, React, TypeScript and PostgreSQL. Local authentication requires your own authorized Privy configuration in a git-ignored `.env.local`. Set `NEXT_PUBLIC_PRIVY_APP_ID`, `NEXT_PUBLIC_PRIVY_CLIENT_ID` (if applicable) and `PRIVY_APP_SECRET` using your own development app. Live integrations require separately configured provider credentials and database access. The hosted Mainnet deployment is the recommended way to evaluate the complete MVP; local development does not enable Mainnet trading.

### Verification

The automated checks use offline fixtures; hackathon deployment credentials are not required.

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:auth:http
```

The build can run without a configured live provider app. Authentication HTTP verification uses synthetic credentials. For database-backed lifecycle tests, see `scripts/check-transaction-postgres.sh` (disposable PostgreSQL).

## Repository

The hackathon submission lives on `gecko-mainnet`. It is an isolated Mainnet beta, not the production release.

- [Architecture](docs/brain/ARCHITECTURE.md)
- [Integration contracts](docs/brain/INTEGRATIONS.md)
- [Engineering and contribution workflow](AGENTS.md)
- [Design system](docs/design-system/README.md)

