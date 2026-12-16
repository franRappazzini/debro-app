# DeBro

**Invest in tokenized stocks and ETFs on Solana.**

DeBro is a decentralized broker that brings the familiar experience of an investment platform to on-chain markets. Its goal is to make investing in tokenized real-world assets more accessible, combining market discovery, company research, portfolio tracking and user-authorized trading in one application.

**[Launch app](https://app.debro.finance)** · [Website](https://debro.finance) · [Learn](https://debro.finance/learn)

## What you can do

- Sign in with email, Google or a supported Solana wallet.
- Discover tokenized stocks and ETFs, explore market prices and charts, and research supported companies.
- Review, buy and sell supported assets using your own Solana wallet.
- Track holdings, valuations and transaction history in a unified portfolio.
- Deposit and transfer supported funds through the available wallet flows.

## How it works

| Integration | Role |
| --- | --- |
| CoinGecko | Current indicative market data integration where configured. Shared legacy indexed data APIs are retained. |
| xStocks | Tokenized stock and ETF identities and verified mint mappings. |
| Jupiter | Swap routing and transaction construction through Swap API V2, with managed execution for embedded wallets and RPC submission for external wallets. |
| Privy | Authentication, embedded wallets and external wallet connections. |
| Solana | On-chain assets, verified balances and finalized transaction settlement. |
| SEC EDGAR | Financial statements and corporate filings for supported issuers. |
| TradingView | Interactive market charts. |

CoinGecko provides indicative market prices on the configured market data paths. Privy and verified Solana RPC state govern wallet access and balances. Executable balances and transaction settlement are verified independently on Solana, while every trade requires explicit user authorization. DeBro does not charge its own trading commission in this MVP; network and provider fees may apply.

On `development`, the post-hackathon web portfolio displays balances, allocation, estimated market value, and transaction history. Personal P&L and average purchase price are temporarily removed ([#293](https://github.com/franRappazzini/debro-app/issues/293)).

## What's new for the CoinGecko × Solana Hackathon (December 1–14, 2026)

DeBro existed before this event as an authenticated, read-only brokerage on Solana Devnet. It already had a responsive broker interface, Privy authentication, xStocks asset metadata and TradingView charts, but its portfolio holdings were illustrative and trading was disabled.

The distinct feature built during the hackathon is **a functional Mainnet investment experience for tokenized stocks and ETFs**, combining live market discovery, real wallet portfolios, company research, and user-authorized trading and settlement.

The following work was implemented from December 1 onward:

| Area | New functionality and improvements |
| --- | --- |
| CoinGecko market data | Integrated market prices and statistics across the verified xStocks catalog, multi-period returns, seven-day sparklines, and shared caching and automatic refresh. [#133](https://github.com/franRappazzini/debro-app/pull/133), [#135](https://github.com/franRappazzini/debro-app/pull/135), [#251](https://github.com/franRappazzini/debro-app/pull/251), [#259](https://github.com/franRappazzini/debro-app/pull/259) |
| CoinGecko wallet portfolio | Integrated Solana wallet balances and indicative valuations, realized and unrealized P&L, and average buy prices for supported positions, with explicit freshness and partial-data states. [#163](https://github.com/franRappazzini/debro-app/pull/163), [#253](https://github.com/franRappazzini/debro-app/pull/253), [#255](https://github.com/franRappazzini/debro-app/pull/255) |
| Jupiter Mainnet trading | Built live quotes, executable order review, explicit user consent, buy/sell signing and execution. Implemented Swap API V2 managed `/order` + `/execute` for embedded wallets and `/build` + Solana RPC submission for external wallets, including fee verification and shared rate-limit coordination. [#139](https://github.com/franRappazzini/debro-app/pull/139), [#141](https://github.com/franRappazzini/debro-app/pull/141), [#153](https://github.com/franRappazzini/debro-app/pull/153), [#262](https://github.com/franRappazzini/debro-app/pull/262), [#265](https://github.com/franRappazzini/debro-app/pull/265), [#269](https://github.com/franRappazzini/debro-app/pull/269), [#271](https://github.com/franRappazzini/debro-app/pull/271) |
| Privy and wallet management | Extended the existing authentication integration to Mainnet wallet selection, user-authorized signing, native funding, and Solana transfers from embedded and external wallets, including supported Token-2022 assets. [#137](https://github.com/franRappazzini/debro-app/pull/137), [#174](https://github.com/franRappazzini/debro-app/pull/174), [#198](https://github.com/franRappazzini/debro-app/pull/198), [#250](https://github.com/franRappazzini/debro-app/pull/250), [#260](https://github.com/franRappazzini/debro-app/pull/260) |
| Solana and financial infrastructure | Added verified Mainnet balances and mint/unit checks, transaction reservations, durable PostgreSQL operation records, idempotent submission, independent finalized settlement, portfolio synchronization, and transaction history with explorer links. [#139](https://github.com/franRappazzini/debro-app/pull/139), [#174](https://github.com/franRappazzini/debro-app/pull/174), [#179](https://github.com/franRappazzini/debro-app/pull/179), [#199](https://github.com/franRappazzini/debro-app/pull/199), [#277](https://github.com/franRappazzini/debro-app/pull/277) |
| xStocks and TradingView | Extended the existing catalog to verified Mainnet identities and improved stock/ETF classification, asset mapping, and chart coverage, with labeled underlying-asset chart fallbacks. [#135](https://github.com/franRappazzini/debro-app/pull/135), [#191](https://github.com/franRappazzini/debro-app/pull/191) |
| SEC EDGAR company research | Built a new fundamentals and filings integration with persisted issuer snapshots, annual/quarterly/TTM financials, historical metric charts, source links, and a bounded refresh worker. [#209](https://github.com/franRappazzini/debro-app/pull/209), [#215](https://github.com/franRappazzini/debro-app/pull/215), [#216](https://github.com/franRappazzini/debro-app/pull/216), [#217](https://github.com/franRappazzini/debro-app/pull/217), [#222](https://github.com/franRappazzini/debro-app/pull/222), [#227](https://github.com/franRappazzini/debro-app/pull/227), [#235](https://github.com/franRappazzini/debro-app/pull/235) |
| Broker experience | Extended the existing Home, Discover, Portfolio and Asset Detail pages with real investment data, a responsive buy/sell ticket, holdings and history tabs, allocation charts, company research, funds management, and desktop/mobile usability improvements. [#155](https://github.com/franRappazzini/debro-app/pull/155), [#196](https://github.com/franRappazzini/debro-app/pull/196), [#201](https://github.com/franRappazzini/debro-app/pull/201), [#239](https://github.com/franRappazzini/debro-app/pull/239), [#279](https://github.com/franRappazzini/debro-app/pull/279), [#280](https://github.com/franRappazzini/debro-app/pull/280), [#283](https://github.com/franRappazzini/debro-app/pull/283) |

The new Mainnet beta is available at [app.debro.finance](https://app.debro.finance). The institutional website, educational platform, initial application shell, and pre-existing Devnet work are not claimed as new hackathon features.

**Development evidence:** [December 1 baseline](https://github.com/franRappazzini/debro-app/tree/9ec8d0b6e05e2a7ef8001192b560032da9923203) · [Submitted application snapshot](https://github.com/franRappazzini/debro-app/tree/4f110bbbfa321c6c0282804b61cf86c34c7e416f) · [Full Git comparison](https://github.com/franRappazzini/debro-app/compare/9ec8d0b6e05e2a7ef8001192b560032da9923203...4f110bbbfa321c6c0282804b61cf86c34c7e416f) (169 commits).

## Try the MVP

Open the hosted app, sign in, select a wallet and explore Discover or Portfolio. To try a trade, fund your selected wallet with supported assets, open an asset, enter an amount and review the order before signing.

**Mainnet beta:** transactions use real assets and funds. Market prices are indicative, trading availability depends on liquidity and wallet eligibility, and successful submission is not the same as finalized settlement. Browsing and research do not require funding a wallet.

## Local development

Requirements: Node.js 26.x, npm and Git.

```bash
git clone https://github.com/franRappazzini/debro-app.git
cd debro-app
git switch development
npm ci
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

The app uses Next.js, React, TypeScript and PostgreSQL. Local authentication requires your own authorized Privy configuration in a git-ignored `.env.local`. Set `NEXT_PUBLIC_PRIVY_APP_ID`, `NEXT_PUBLIC_PRIVY_CLIENT_ID` (if applicable) and `PRIVY_APP_SECRET` using your own development app. Use Devnet and offline fixtures for web development. The hosted Mainnet beta belongs to the frozen hackathon branch and retains its existing user-authorized testing policy.

### Verification

The automated checks use offline fixtures; live deployment credentials are not required.

```bash
npm run lint
npm run typecheck
npm test
npm run build
npm run test:auth:http
```

The build can run without a configured live provider app. Authentication HTTP verification uses synthetic credentials. For database-backed lifecycle tests, see `scripts/check-transaction-postgres.sh` (disposable PostgreSQL).

## Repository

Post-hackathon web work targets `development`. The `gecko-mainnet` branch is frozen for this migration. DeBro Mobile and React Native work are on hold. Releases from `staging` and `main` remain manual Owner decisions. See the [migration audit](docs/jupiter-market-data-migration.md) for the proposed Jupiter Price V3 and Tokens V2 migration and the [GitHub workflow](docs/GITHUB_WORKFLOW.md) for integration and environment boundaries.

- [Architecture](docs/brain/ARCHITECTURE.md)
- [Integration contracts](docs/brain/INTEGRATIONS.md)
- [Engineering and contribution workflow](AGENTS.md)
- [Design system](docs/design-system/README.md)

