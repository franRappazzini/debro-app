# DeBro App

DeBro is a decentralized brokerage experience for tokenized assets on Solana. The MVP combines asset discovery, indicative market information, Privy authentication and wallets, real portfolio data and user-authorized trading with Jupiter. Availability depends on the environment, verified asset, wallet, liquidity and transaction authorization; no asset is guaranteed tradable.

## Engineering

Start with [AGENTS.md](AGENTS.md), then read the relevant [Brain topic](docs/brain/README.md). Follow the [agent factory](.factory/README.md), [GitHub workflow](docs/GITHUB_WORKFLOW.md) and [security baseline](docs/security/SECURITY_RULES.md). For implementation, use a GitHub issue and a short instruction such as `Implement issue #N`. Work autonomously using the available development environment; no specific IDE, model or agent runtime is required. Use configured provider MCP tools and official SDKs where relevant.

| Branch | Purpose |
| --- | --- |
| development | Devnet and offline trading fixtures |
| dev3 | Isolated hackathon branch; do not synchronize automatically |
| gecko | Mainnet market research/indicative pricing; read-only trading |
| gecko-mainnet | Privy-authenticated Mainnet MVP Preview; persistent supported user-authorized Buy/Sell |
| staging | Owner-controlled Mainnet release candidates; trading disabled by default |
| main | Owner-controlled production releases |

See the [Mainnet testing runbook](docs/security/GECKO_MAINNET_RUNBOOK.md) for current configuration, testing and recovery. Vercel automatically deploys eligible integrated branches according to repository/project configuration. Staging and production remain manual Owner releases. No agents sign or move live funds.

## Local development

Use the Node version in package.json (currently 26.x) and the committed lockfile.

```sh
npm ci
npm run dev
```

Open http://localhost:3000. Configure only authorized local credentials through the existing environment mechanism; never commit secrets. Local development is not Mainnet execution acceptance.

Useful commands:

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:auth:http
bash scripts/check-transaction-postgres.sh
```

Run the checks relevant to the change and use existing CI for full validation. The PostgreSQL script uses a disposable database for financial lifecycle tests. Follow the [audit policy](docs/security/PRIVY_DEVELOPMENT_EXCEPTION.md); do not bypass findings or extend exceptions. Consult package.json and the lockfile for current dependency versions. Historical evidence is not a current configuration guide.

## Application

The login-first broker has Home (/), Discover (/discover), Portfolio (/portfolio), Asset Detail (/assets/[id]) and Login (/login). Privy verifies server sessions and selected-wallet association. xStocks supplies verified asset identity; CoinGecko supplies indicative market and indexed holdings data; TradingView charts are informational. Jupiter Swap V2 /order + /execute is the sole direct trading integration. Actual executable balances, reviewed terms, consent and finalized history are separate from indicative information. Read-only environments cannot execute trades.

See [integration contracts](docs/brain/INTEGRATIONS.md) for actual boundaries, [architecture](docs/brain/ARCHITECTURE.md) for environments, [design system](docs/design-system/README.md) and [product design](docs/brain/PRODUCT_DESIGN.md) for UI guidance. Old demo and development evidence is retained under docs/evidence for reference.
