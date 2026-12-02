# Active integration choices

| Provider | MVP use | Boundary |
| --- | --- | --- |
| Jupiter Swap API V2 | Only approved direct swap execution provider | Mainnet-only. Owner-authorized quote-only reads on `gecko`; offline transaction contracts in development and restricted manual Mainnet staging canaries before production |
| xStocks Public Assets API | Issuer identity, asset status, deployments | Development/Stage APIs are Devnet; Production API is Mainnet; reconcile exact mint, network, Token Program and decimals |
| Privy | Exclusive authentication/session/wallet provider | Official React and Node SDKs through concrete adapters; [temporary development exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) manually merged in PR #30; email/Google/Solana-only wallet login, server checks and official recovery are covered in [authentication evidence](../evidence/privy-auth/README.md); transaction signing remains excluded; the Owner approves wallet-ownership sign-in messages interactively |
| Solana RPC | Token and balance reads, transaction inspection/simulation/finality | RPC cluster and genesis checks; no Devnet/Mainnet mixing |
| TradingView widgets | Informational charts | Not a source for executable prices or settlement evidence |

## `gecko` research market data

CoinGecko Pro provides indicative research data for a static registry of 108 verified Solana Mainnet xStocks. The registry is not a trading allowlist and remains separate from Devnet wallets, balances and execution. Issuer identity and ISINs were matched by exact mint, and Mainnet mint initialization, program and decimals were verified on 2026-12-01. On 2026-12-02, RWA detail membership verified 90 stocks and 17 ETFs; SHEINx remains unknown. Unknowns appear only in All.

Display prices use the verified CoinGecko coin ID's individual xStock market price, falling back to the verified RWA ID's aggregated tokenized market price. Price and change always come from the same source, with scope and provider timestamp retained. Neither source is a verified Solana execution quote. Token liquidity, market capitalization, FDV and volume remain mint-specific. Coin and RWA display datasets refresh at 60 seconds; token statistics refresh at 300 seconds, and cached datasets expire after 900 seconds. Mint statistics use batches of at most 20 and at most three concurrent upstream requests. Runtime refresh does not call issuer APIs or individual RWA detail endpoints.

Home, Discover, Asset Detail and Global Search share one authenticated query with client-side expiry based on dataset retrieval times. Mainnet research links explicitly identify their network; portfolio and wallet data remain on Devnet. CoinGecko price-unit compatibility with Token-2022 Scaled UI Amount semantics remains unverified; quotes are ineligible for valuation, sizing and execution. Jupiter market data may replace CoinGecko later if API access expires, without changing execution restrictions.

The authenticated application embeds TradingView's Advanced Chart iframe and also loads the provider bootstrap script in the application document. That third-party script runs with authenticated page privileges; reviewing or isolating it is deferred security work required before live trading, and the iframe alone does not isolate the bootstrap. No CSP relaxation is part of this integration.

## Jupiter transaction invariants
`/order` → independent backend validation/inspection → explicit user-wallet signing → `/execute` → persisted states and on-chain finalized reconciliation. Validate programs, top-level/inner instructions/CPI, accounts, V0 Address Lookup Tables, signer, payer, mint, net economic effects, slippage, price impact, limits and all third-party/network fees. Reject unknown behavior.

**No fee charged by DeBro in initial MVP:** do not implement Jupiter `referralAccount`, `referralFee`, fee accounts, monetization configuration or sponsor fees. The user pays applicable external fees; inspect amounts and payer. Initial guardrails: USD 1,000 per transaction / USD 5,000 per day, backend-enforced; user-editable slippage/impact within approved limits. Solana V0 only.

No direct second liquidity/execution provider, xChange/Jito/escrow, gas sponsorship, or generic provider router for the MVP. Internal routers returned by Jupiter are permitted *only when each concrete transaction passes review*.

### Offline transaction core

The offline transaction core validates canonical Solana V0 wire bytes, ordered
signers, the fee payer and the expected blockhash. It resolves lookup addresses
from independently verified snapshots and commits to the exact message bytes
with SHA-256. The unwired Privy sign-only adapter binds explicit approval to the
authenticated user, selected wallet, chain and message commitment. It checks the
wallet signature and preserves other slots, including empty slots. Offline tests
use synthetic V0 packets and mocked wallets. Jupiter's [Documentation MCP](https://developers.jup.ag/docs/mcp)
and its Swap V2 OpenAPI schema were consulted alongside [Order & Execute](https://developers.jup.ag/docs/swap/order-and-execute).
The `maxSupportedTransactionVersion=0` order parameter is a ceiling; independently
inspect the returned wire message. A null transaction is a quote without a taker,
and an empty transaction means a quote could not be built. JupiterZ may need a
market-maker signature and Jupiter can automatically sponsor gas. Neither is
authorized by this foundation. No router, program, CPI, fee, or economic effect
has yet been validated for execution. The existing TradingView bootstrap script
must be isolated or reviewed before live trading.

### Offline Jupiter Swap V2 contracts and economics

The Node-only adapter uses injected fixtures for Meta-Aggregator order and execute.
The [Jupiter Documentation MCP](https://developers.jup.ag/docs/mcp) Swap V2
OpenAPI schema defines the parameters and response fields. The adapter recognizes
Metis, JupiterZ, Dflow and OKX, requests V0 and checks the actual wire version.
Automatic slippage estimation is the default. An explicit customization is
optional and must stay within the independently enforced maximum. See Jupiter's
[order mode documentation](https://developers.jup.ag/docs/swap/order-and-execute#order-mode).
Quote-only and unavailable transactions are separate from malformed orders and
provider errors. Execute responses are reports, not finality evidence. Timeouts,
rate limits, and ambiguous responses never trigger a retry or replacement order.

Only the synthetic fixture program can pass the offline economic and execute
checks. The simulation evidence is bound to the message and Mainnet fixture
network. It is checked against an independently reviewed instruction trace,
mint and wallet token account identities, classic SPL transfer CPIs, and every
resolved account's SOL and token changes. Native SOL swaps, account creation,
rent, Token-2022 extensions, sponsorship and extra signers are outside this
fixture profile. JupiterZ can parse with a market-maker slot but fails economic
validation under the current policy. None of the four production routers has
an independently verified program and CPI profile.

USD limits use the larger of independently valued input and output bounds plus
fees, rounding each valuation up to a microdollar. Rates are explicit rational
upper bounds per raw atom and expire within the fixture freshness window. There
is no USDC peg assumption.

### Live indicative Jupiter quotes on `gecko`

`GET /api/trading/quote?assetId=aaplx&direction=buy&inputAtoms=10000000` requires
a verified Privy session through the bearer header or session cookie, and uses
private, uncached responses. The per-instance quota is 12 requests per verified
user per minute. `buy` means native Mainnet USDC → a verified Mainnet xStock and
`sell` reverses that pair. The server resolves both mints from its network config
and verified registry. The client sends the registry asset ID and a positive,
canonical u64 string in raw input atoms.

The server transport uses `JUPITER_API_KEY` to call only Jupiter's
[GET Swap V2 order](https://developers.jup.ag/docs/api-reference/swap/order),
with a 5-second deadline, a 128 KiB decoded body cap and redirects disabled. It
omits the taker, slippage override, referral, payer and router exclusions. It
requests ExactIn and a V0 ceiling. Missing credentials affect only the quote
endpoint. The API returns normalized raw atoms, router, minimum output,
slippage, signed price impact in percentage points, available fee estimates
and timestamps. Missing fees and expiry remain null. This quote path accepts
only null transactions and returns `eligibleForExecution: false` on every quote.
Raw xStock quantities have no scaled-share meaning, and the endpoint performs
no USDC-to-USD valuation.

[Live evidence](../evidence/jupiter-spot-quotes/README.md) covers 20 authorized
requests for AAPLx, NVDAx, TSLAx, SPYx and QQQx in both directions. Metis and
JupiterZ produced quotes. All sampled quotes reported zero slippage and
network fees, with no platform fee atom amount or expiry. Live fees, router
behavior and expiry for future orders with a taker require separate validation.

### Offline transaction journal and reconciliation

Migration `db/migrations/0001_transaction_journal.sql` creates the PostgreSQL
journal. The repository serializes reservations per user across wallets, validates
exposure under that lock, and creates the intent and reservation atomically.
Identical retries return the existing intent. A conflicting payload, provider
request ID, or transaction message cannot create a second reservation. All
user-scoped transitions require the original user and wallet.

Before fixture dispatch a compare-and-set commits the pending attempt and exact
signature. The claim requires the persisted approval, held reservation, signed
message and fresh economic evidence. A worker that restarts after claiming only
reconciles. A provider receipt cannot settle a transaction. Confirmed,
unavailable, missing and ambiguous observations keep the reservation held, even
across midnight. Finalized evidence must independently match the signed packet,
network, account identities and reviewed effects. Finalized failures may only
charge the reviewed network fee. The full reserved amount counts toward the cap
on the reservation day and the day finality is observed. Expired unclaimed
intents release their holds. A claimed intent can release an expired hold only
with independently supplied proof that the complete finalized landing window
was searched after the last valid block height. A mismatch preserves the journal.

Run `bash scripts/check-transaction-postgres.sh` to apply the migration and
exercise the pipeline and concurrency on a fresh PostgreSQL cluster. The runner
uses a private local Unix socket, disables TCP and removes the cluster afterward.

Real execution still requires all of the following:

- Token-2022 and xStocks account, instruction and economic-effect validation.
- Verified Jupiter router programs and CPI behavior.
- Authorization for JupiterZ additional signers and external fee payers.
- Independently verified live valuation evidence.
- TradingView bootstrap isolation from the authenticated application document.
- An isolated Mainnet environment and explicit Human Owner authorization.

### Wallet amount review in progress

Portfolio reads remain Devnet-only and aggregate associated wallets; association is not selection or signing authority. No Mainnet wallet functionality is active. CoinGecko prices remain ineligible for portfolio valuation. The reader returns finalized SOL and native USDC balances as exact integer strings, per wallet and in aggregate. Frozen USDC is included only in total holdings; initialized accounts contribute to a potentially available amount that does not guarantee transaction execution. Catalog and xStock mint failures do not suppress cash balances; affected positions are unavailable. Mainnet configuration is fixed identity metadata and is inactive for user wallet reads.

A review of the official Token-2022 sources found a discrepancy needing resolution before Scaled UI Amount handling can be considered verified: the [on-chain interface](https://github.com/solana-program/token-2022/blob/HEAD/interface/src/extension/scaled_ui_amount/mod.rs) formats the scaled f64 to the mint's decimals, while the [JavaScript helper](https://github.com/solana-program/token-2022/blob/HEAD/clients/js/src/amountToUiAmount.ts) truncates the scaled atoms before formatting. The existing reader follows the latter; fractional-atom cases can differ. Raw and base quantities remain exact, and scaled positions remain ineligible for valuation. This is not evidence that the existing scaled display is protocol-equivalent.


### Devnet wallet selection and deposits

The authenticated broker session owns an in-memory wallet selection shared by Home, Portfolio and the account menu. One associated wallet is selected automatically; multiple wallets require a choice, and removed wallets cannot remain selected. Session teardown and identity changes discard the selection. Selection does not authorize signing. Selected-wallet SOL and potentially available USDC are shown separately from aggregate xStock holdings, with exact decimal-string formatting. A 60-second-old or failed snapshot is stale and cannot authorize deposit instructions.

The compact account menu copies only a currently verified associated wallet, independently of balance-read availability. Deposit actions remain disabled in deployed environments. The Owner authorized an experimental Privy funding preview only in Next.js development mode, on loopback hostnames, with `NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW=true`, a valid session and a fresh verified selected wallet. It opens the SDK on Solana Devnet with manual funding as the default; other dashboard-configured funding methods may remain available. This is UI inspection only: do not use alternate methods, sign, pay or transfer. Closing the flow invalidates the existing portfolio query. The previous custom dialog remains removed. Withdrawals, trading and Mainnet financial activation remain unavailable. A separately approved Mainnet RPC configuration, wallet isolation and Human Owner activation are prerequisites.
