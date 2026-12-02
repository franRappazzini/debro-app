# Wallet UI checks

The screenshots in `screenshots/` use the isolated offline authentication server and synthetic Solana RPC responses. They contain only synthetic addresses. The multi-wallet fixture returned two associated wallets, 1.25 SOL and 12.345678 test USDC per wallet. No Mainnet user wallet was queried.

At 1440×900 and 390×844, the Orca browser showed no deposit destination until an account-menu selection, then displayed the selected wallet's separate balances. Selection persisted during client navigation from Home to Portfolio. The Devnet dialog displayed the full selected synthetic address, test-asset and network labels, and the real-funds warning. The copy action reported confirmation. The separate RPC failure fixture displayed unavailable balances and a disabled deposit button. See `home-1440.png`, `home-390.png`, `portfolio-1440.png`, `portfolio-390.png`, `account-1440.png`, `deposit-390.png`, and `unavailable-390.png`.

The visual checks used Orca's embedded browser with synthetic fixtures; they are not evidence of real transfers or signing. Unit and offline HTTP results are recorded in the PR.
