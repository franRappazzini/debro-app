# DeBro App

DeBro is a decentralized brokerage experience for tokenized assets on Solana, designed to make discovering, monitoring, and trading eligible tokenized equities feel as intuitive as using a traditional broker.

The MVP is a responsive web application with asset discovery, issuer metadata, wallet-linked portfolios, and eventually user-authorized trading. Availability depends on asset, wallet, liquidity, jurisdiction, and transaction safety checks; no asset is guaranteed to be tradable.

**Project status:** new application foundation. No trading, custody, or financial execution is implemented or enabled.

## Engineering

This private repository is the implementation workspace. Start with [AGENTS.md](AGENTS.md) and [the Brain index](docs/brain/README.md). The current roadmap is in [ROADMAP.md](docs/brain/ROADMAP.md).

- `development`: integration and Devnet development (Jupiter is mocked here).
- `staging`: human-controlled release candidates on Solana Mainnet, with execution disabled by default.
- `main`: human-controlled production releases.

No auto-deployments, database environments, authentication, or live trading have been configured in this initial documentation package.
