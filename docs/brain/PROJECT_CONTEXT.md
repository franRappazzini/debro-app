# Product context — DeBro MVP

DeBro is a decentralized brokerage for eligible tokenized real-world assets on Solana. The experience should feel like a serious, intuitive broker: discover assets, inspect information, monitor real holdings and buy/sell through explicit user authorization. The application domain is app.debro.finance; the institutional website is separate.

- Identity and wallets: Privy, with verified user/wallet association and user-controlled signing.
- Assets: xStocks issuer identity and exact on-chain mint verification.
- Market data: CoinGecko indicative market data where configured, separately labelled TradingView charts and SEC EDGAR fundamentals. See the [proposed market-data migration](../jupiter-market-data-migration.md) for Jupiter Price V3 and Tokens V2.
- Trading: Existing Jupiter Swap API V2 order, execute and build paths. DeBro owns authorized economics and the investment experience.
- Custody: never hold user signing keys or trade autonomously.
- Launch UI: English, USD display, existing i18n and design system.
- Monetization: no DeBro commission or referral in initial MVP.

Post-hackathon web work runs on `development`, using Devnet and offline fixtures. The existing user-authorized Mainnet beta stays on the frozen `gecko-mainnet` branch. DeBro Mobile and React Native work are on hold. See the [architecture](ARCHITECTURE.md) and [Mainnet runbook](../security/GECKO_MAINNET_RUNBOOK.md). Public eligibility and releases require separate Owner decisions.
