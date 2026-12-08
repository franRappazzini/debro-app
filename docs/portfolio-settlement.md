# Portfolio observations and settlement

The selected-wallet portfolio uses finalized Solana RPC balances. A position aggregates every verified token account for its mint; USDC total and unfrozen balances and native SOL are separate. The shared session-owned React Query snapshot retains account amounts and observation slots. It is loaded on session and wallet selection, and on explicit refresh. Executable order balances are independently verified and refreshed on demand.

A successfully reconciled operation can carry its operation ID, finalized slot, and wallet-owned pre/post account effects. The cache applies those effects only when the wallet, account identities, amounts, and mint evidence match its snapshot. Duplicate IDs and finalized slot ordering prevent reapplication and old responses replacing a later update. When the snapshot does not supply enough context, the fallback reads the affected mint, USDC and SOL at or after the finalized slot; it merges only those components and preserves other holdings. A missing or failed read remains unavailable or stale. Legacy receipts without a slot cannot establish post-settlement freshness. The transaction journal, consent, reservations, signing, and reconciliation remain the source of financial execution state.

CoinGecko prices are indicative and do not supply holdings or spending authority. The existing shared market query provides an individual xStock quote when the mint's multiplier is one. For a non-unit scaled multiplier, the on-chain CoinGecko token dataset supplies its mint, decimals, raw supply, normalized supply, price and fully diluted valuation (FDV). The client checks that the normalized supply equals raw supply divided by the mint's decimal factor, and that FDV agrees with that supply times the same dataset's price. CoinGecko describes FDV as total supply times current price; these checks establish the price unit used by the on-chain dataset without relying on an indexed wallet balance. The current finalized RPC base quantity determines the USD estimate, and the displayed per-unit price is converted to the position's scaled UI quantity. Quotes are withheld when identity, units, arithmetic, or freshness cannot be established. They do not authorize a trade.

References: [CoinGecko on-chain token prices](https://docs.coingecko.com/reference/onchain-simple-price), [CoinGecko FDV methodology](https://www.coingecko.com/learn/what-is-fully-diluted-valuation-fdv-in-crypto), and [Solana scaled UI integration](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide).

## Finalized investment history

Portfolio and Mainnet Asset Detail read the selected wallet's successful DeBro
buys and sells from the canary journal. The history endpoint verifies the
current Privy session and wallet association on every page. Results are
ordered by finalized slot, with the operation ID breaking ties. Trade amounts
use the verified debit and net credit, with the persisted review scale for
share quantities. Verified swap fees deducted from output are shown in the
output asset. Dates use the transaction's observed block time in UTC
when available.

A completed buy with a historical funding leg has separate funding and
investment amounts and Explorer links. The link for each leg uses its
canonical finalized Mainnet signature. Pre-cutover terminal data can come
from an Owner-authenticated legacy snapshot. Missing evidence is shown as
unavailable. Standalone funding, failed trades and unresolved operations are
excluded. The read requires no migration or transaction submission.
