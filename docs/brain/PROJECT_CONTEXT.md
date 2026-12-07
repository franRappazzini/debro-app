# Product context — DeBro MVP

DeBro is a decentralized brokerage for eligible tokenized real-world assets on Solana. The experience should feel like a serious, intuitive broker: discover assets, inspect information, monitor real holdings and buy/sell through explicit user authorization. The application domain is app.debro.finance; the institutional website is separate.

- Identity and wallets: Privy, with verified user/wallet association and user-controlled signing.
- Assets: xStocks issuer identity and exact on-chain mint verification.
- Market data: CoinGecko indicative market and indexed portfolio data; TradingView informational charts.
- Trading: Jupiter Swap API V2 /order + /execute; provider owns routing and execution, DeBro owns authorized economics and the investment experience.
- Custody: never hold user signing keys or trade autonomously.
- Launch UI: English, USD display, existing i18n and design system.
- Monetization: no DeBro commission or referral in initial MVP.

Private Mainnet user-authorized testing is already approved and implemented on gecko-mainnet. The current priority is reliable, responsive buy/sell, truthful balances and finalized history. This is not a public launch; functionality varies by environment and actual asset/wallet/liquidity availability. See the [architecture](ARCHITECTURE.md) and [runbook](../security/GECKO_MAINNET_RUNBOOK.md). Public eligibility and releases require separate Owner decisions.
