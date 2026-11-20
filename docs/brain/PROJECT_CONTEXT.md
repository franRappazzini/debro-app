# Product context — DeBro MVP

DeBro is a decentralized broker-like interface for eligible tokenized assets. The application domain is `app.debro.finance`; the institutional website is a separate project.

The product should feel like a serious brokerage (not a generic crypto dashboard): search and inspect assets, examine issuer information and indicative charts, link a wallet, monitor token holdings, and eventually buy/sell eligible tokenized equities using user-authorized Solana transactions.

- **Chain:** Solana.
- **Identity/wallets:** Privy with embedded and external wallets, with server-side authorization checks.
- **Issuer and asset identity:** xStocks metadata plus exact on-chain mint/network verification.
- **Prices and charts:** informative TradingView widgets, never the sole execution-price source.
- **Trading:** Jupiter Swap API V2 Meta-Aggregator, real swaps only on Mainnet after approval.
- **Custody:** user controls wallet authorization; DeBro must not hold user signing keys.
- **Localization:** English (`en`) launch UI, USD initially; i18n required from first scaffold.
- **Monetization:** no DeBro commission or referral program in the initial MVP.

Features require independent security, eligibility and operational gates before being offered to users. Do not imply trading is available while only mock screens or contracts exist.
