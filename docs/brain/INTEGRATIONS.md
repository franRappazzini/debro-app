# Active integration choices

| Provider | MVP use | Boundary |
| --- | --- | --- |
| Jupiter Swap API V2 | Only approved direct swap execution provider | Mainnet-only. Owner-authorized quotes on `gecko` and isolated unsigned-order diagnostics; offline transaction contracts in development and restricted manual Mainnet staging canaries before production |
| xStocks Public Assets API | Issuer identity, asset status, deployments | Development/Stage APIs are Devnet; Production API is Mainnet; reconcile exact mint, network, Token Program and decimals |
| Privy | Exclusive authentication/session/wallet provider | Official React and Node SDKs through concrete adapters; [temporary development exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) manually merged in PR #30; email/Google/Solana-only wallet login, server checks and official recovery are covered in [authentication evidence](../evidence/privy-auth/README.md); transaction signing remains excluded; the Owner approves wallet-ownership sign-in messages interactively |
| Solana RPC | Token and balance reads, transaction inspection/simulation/finality | RPC cluster and genesis checks; no Devnet/Mainnet mixing |
| TradingView widgets | Informational charts | Not a source for executable prices or settlement evidence |

## `gecko` research market data

CoinGecko Pro provides indicative research data for a static registry of 108 verified Solana Mainnet xStocks. The registry is not a trading allowlist and remains separate from Devnet wallets, balances and execution. Issuer identity and ISINs were matched by exact mint, and Mainnet mint initialization, program and decimals were verified on 2026-12-01. On 2026-12-02, RWA detail membership verified 90 stocks and 17 ETFs; SHEINx remains unknown. Unknowns appear only in All.

Display prices use the verified CoinGecko coin ID's individual xStock market price, falling back to the verified RWA ID's aggregated tokenized market price. Price and change always come from the same source, with scope and provider timestamp retained. Neither source is a verified Solana execution quote. Token liquidity, market capitalization, FDV and volume remain mint-specific. Coin and RWA display datasets refresh at 60 seconds; token statistics refresh at 300 seconds, and cached datasets expire after 900 seconds. Mint statistics use batches of at most 20 and at most three concurrent upstream requests. Runtime refresh does not call issuer APIs or individual RWA detail endpoints.

Home, Discover, Asset Detail and Global Search share one authenticated query with client-side expiry based on dataset retrieval times. Mainnet research links explicitly identify their network; portfolio and wallet data remain on Devnet. CoinGecko price-unit compatibility with Token-2022 Scaled UI Amount semantics remains unverified; quotes are ineligible for valuation, sizing and execution. Jupiter market data may replace CoinGecko later if API access expires, without changing execution restrictions.

The asset detail page uses an inert, script-free wrapper with a restrictive CSP for the public TradingView chart. The widget executes on the pinned TradingView origin with sandbox restrictions, no referrer and no application messaging. TradingView receives the chart symbol and display options. See [C3.1 chart isolation](../evidence/jupiter-spot-quotes/C3_1_MAINNET_READINESS.md#tradingview).

## Jupiter transaction invariants
`/order` → independent backend validation/inspection → explicit user-wallet signing → `/execute` → persisted states and on-chain finalized reconciliation. Validate programs, top-level/inner instructions/CPI, accounts, V0 Address Lookup Tables, signer, payer, mint, net economic effects, slippage, price impact, limits and all third-party/network fees. Reject unknown behavior.

**No fee charged by DeBro in initial MVP:** do not implement Jupiter `referralAccount`, `referralFee`, fee accounts, monetization configuration or sponsor fees. The user pays applicable external fees; inspect amounts and payer. Initial guardrails: USD 1,000 per transaction / USD 5,000 per day, backend-enforced; user-editable slippage/impact within approved limits. Solana V0 only.

No direct second liquidity/execution provider, xChange/Jito/escrow, gas sponsorship, or generic provider router for the MVP. Internal routers returned by Jupiter are permitted *only when each concrete transaction passes review*.

### Transaction core

The offline transaction core validates canonical Solana V0 wire bytes, ordered
signers, the fee payer and the expected blockhash. It resolves lookup addresses
from independently verified snapshots and commits to the exact message bytes
with SHA-256. The Privy sign-only adapter binds explicit approval to the
authenticated user, selected wallet, chain and message commitment. It checks the
wallet signature and preserves other slots, including empty slots. Offline tests
use synthetic V0 packets and mocked wallets. Jupiter's [Documentation MCP](https://developers.jup.ag/docs/mcp)
and its Swap V2 OpenAPI schema were consulted alongside [Order & Execute](https://developers.jup.ag/docs/swap/order-and-execute).
The `maxSupportedTransactionVersion=0` order parameter is a ceiling; independently
inspect the returned wire message. A null transaction is a quote without a taker,
and an empty transaction means a quote could not be built. JupiterZ may need a
market-maker signature and Jupiter can automatically sponsor gas. Neither is
authorized by this foundation. No router, program, CPI, fee, or economic effect
has yet been validated for execution. TradingView bootstrap code was removed from the application document in C3.1.

### Owner-only Mainnet candidate

C3.2 adds separate guarded Mainnet review, approval, sign-only, execution and
reconciliation paths for reviewed sponsored JupiterZ transactions. The journal
keeps provider request IDs server-side and claims each dispatch before contacting
Jupiter. Independent finalized RPC verifies the full packet and matches balance
deltas and CPI against verified simulation. Unresolved operations retain holds.
The versioned policy remains inactive. The isolated Preview and funded runtime
compatibility remain pending. See the [deployment runbook](../security/GECKO_MAINNET_RUNBOOK.md).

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

### Order routing and slippage settings (D4-R.3)

Default order discovery is unrestricted across Metis, JupiterZ, DFlow and
OKX. Each returned packet still needs independent inspection and simulation;
a router is never trusted because it appears in the default set. Automatic
slippage is the default and the request omits `slippageBps` entirely. An
explicit custom tolerance is an exact integer from 10 to 500 bps and is sent
unchanged. The provider's returned slippage must not exceed the requested
custom value or the automatic ceiling; a violation is reported and never
silently requoted with a wider tolerance. A JupiterZ-only RFQ request is
fixed-output and still sends the exact selected Custom value (Auto omits it);
its zero effective output tolerance is validated separately from the requested
setting. The requested Auto/Custom setting is persisted in the
immutable review and approval terms and revalidated at reservation, signing and
submission. Managed ExactIn orders protect a
minimum output, while RFQ orders bind a fixed fill. A temporary canary policy
may additionally require a fixed sale output; a managed sale is rejected with
`policy_sale_output_unverified` because its on-chain instruction establishes a
floor, not a hard maximum. The general managed-sale path remains available
outside that temporary canary limit.

Only the synthetic program can pass offline economic and execution checks.
The original single-signer SPL profile and a sponsored three-signer investment
fixture share v0 inspection, the journal and finalized reconciliation.
The sponsored fixtures cover checked Token-2022 transfers, existing and newly
created destination accounts, and independently checked fees and rent. No
production router qualifies for execution.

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

### xStocks mint units and indicative freshness

Mainnet quote display and Devnet portfolio holdings share the mint parser and
conversion rules. The quote endpoint reads the configured public Mainnet RPC
with a three-second deadline. It verifies genesis and fetches native USDC,
the exact registry xStock, and the Clock at the same finalized bank. The
wallet reader still uses Devnet. [Block B1 mint evidence](../evidence/jupiter-spot-quotes/MINT_COMPATIBILITY.md)
records five representative xStocks with distinct mint addresses and current
authority and extension data.

Raw atoms stay exact unsigned 64-bit strings. The response adds
`displayAmounts.input`, `output` and `minimumOutput`. Each leg gives exact
unscaled decimals and a unit of `native-usdc` or `xstock`. Scaled xStock values
are optional. `displayAmounts.scaledUiEvidence` identifies the observed Clock
and slot and when the evidence expires. The fixed registry decimals support
unscaled display when live evidence is unavailable. Unknown or unreadable
extensions, mismatched mints or clusters, stale Clock or RPC failure leave
scaled amounts null. The UI-scale parser recognizes the eight sampled
extensions for display. Transfer support depends on each extension's behavior
and its actual state at the time of an order.

Select the new multiplier when Clock reaches the scheduled timestamp, including
the exact boundary. Evidence lasts at most 30 seconds from observation and
60 seconds from the chain timestamp. A Clock over five seconds ahead is rejected.
Old evidence expires at a known scheduled activation even if the finalized
Clock is still behind. A consumer displaying scaled values applies the earlier
of the quote and evidence deadlines.

The earlier Rust/JS discrepancy was version-specific. The
[July 2026 Rust change](https://github.com/solana-program/token-2022/commit/81f842bf8d944d087691fe94bd174cc7dd7d11cb)
removed forward truncation and was
[reverted](https://github.com/solana-program/token-2022/commit/1836d3e50b3cf1f001d2980652c96e6ea983a1f5).
The [current upstream interface](https://github.com/solana-program/token-2022/blob/1836d3e50b3cf1f001d2980652c96e6ea983a1f5/interface/src/extension/scaled_ui_amount/mod.rs)
and [Solana integration guide](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide)
support the chosen rounding policy. Forward conversion multiplies in binary64,
truncates scaled atoms toward zero, then formats to mint decimals with
Rust's ties-to-even fixed formatting. With a two-decimal mint, 101 atoms at
0.99 display as 0.99. Inverse conversion divides by the multiplier adjusted
for decimals, and truncates toward zero. Binary64 boundaries can lose a
fraction of an atom or make a forward/inverse round-trip non-identical. The
inverse rejects raw results at or above 2^53 rather than applying the program's
saturating u64 cast. Use exact raw atoms at those magnitudes. Native USDC
decimal conversion uses integer arithmetic through u64 max and rejects
fractional atoms. These conversions provide no USD valuation. This block
compared official source and real mint configuration without an on-chain
conversion or simulation.

The API preserves Jupiter's `expiresAt`, fee values, gasless flag and slippage.
A missing fee amount stays null. Zero fees or slippage in a taker-free quote
are point-in-time observations. `displayFreshUntil` uses the provider expiry
when supplied. Otherwise it is retrieval time plus the server-side
`JUPITER_QUOTE_DISPLAY_TTL_MS` setting, default 15000 ms. The accepted range is
5000–60000 ms and invalid settings fall back to the default. This timestamp
only controls indicative display. Every quote remains ineligible for execution.

### Indicative investment ticket (C1)

The same authenticated, rate-limited GET quote route also accepts
`inputQuantity` in place of `inputAtoms` for Sell. The server uses one fresh
Mainnet mint observation for conversion and presentation. C1 sizes typed Sell
quantities by flooring the exact decimal-to-multiplier ratio with integer
arithmetic. The B1 program-compatible display conversion presents the
actual quoted quantity. A minimum is displayed at or below both the exact
scaled floor and program display. Existing raw requests retain their
contract. Buy converts decimal USDC to six-decimal raw units exactly.

The ticket waits 500 ms after amount changes, cancels superseded reads and
pauses price requests for one minute after HTTP 429. A fresh review and any
explicit review refresh request the same exact raw input. Quote and mint
deadlines are independent and response timestamps conservatively bound
display time. The displayed estimate expires at the earlier deadline.
Refresh compares snapshot terms and flags changes while keeping the user in
review. Edit, side, asset and wallet context changes invalidate the review.
There is no background review refresh.

Effective unit price divides quoted USDC by the scaled xStock quantity
using integer decimal arithmetic. Totals come from the quote. The ticket
shows a positive indicative trading-cost rate when supplied and labels the
amount and network fees unconfirmed. The [Jupiter Order contract](https://developers.jup.ag/docs/api-reference/swap/order)
describes the rate as including the platform fee and possible additional
charges. The ticket makes no assumptions about fee inclusion, payer or
sponsorship and applies no additional deduction. This prevents double
counting and leaves actual fees to taker-specific validation.

Current wallets and portfolio balances remain Devnet-only and are never
consulted for Mainnet funds. If compatible selected-wallet evidence becomes
available in a separately authorized block, shortcuts floor the percentage
of the verified raw balance. Sell Max preserves the complete raw balance.
C1 has no financial confirmation. C2 still needs a durable approval and
order lifecycle tied to refreshed immutable taker-specific economics,
revalidated limits and fees, idempotency, expiry, and reconciliation. C3
still needs separately authorized Privy wallet binding and inspected Jupiter
transaction integration. [C1 visual and live verification](../evidence/jupiter-spot-quotes/C1_INVESTMENT_EXPERIENCE.md)

### JupiterZ and external fee payer review

The Jupiter Documentation MCP's [Order & Execute](https://developers.jup.ag/docs/swap/order-and-execute),
[Gasless Swaps](https://developers.jup.ag/docs/swap/advanced/gasless) and
[Execute schema](https://developers.jup.ag/docs/api-reference/swap/execute)
describe an RFQ order carrying the taker and a market-maker signer. JupiterZ
pays signature and priority fees through the market maker, and Jupiter can
cover output ATA rent. Jupiter forwards the taker-signed packet and original
request ID so the market maker can co-sign during managed execution. Automatic
Jupiter sponsorship is a distinct path that may add Jupiter's gas wallet as a
signer and recover cost through the swap fee. Compare the fee payer fields with
the taker and the actual message. The integrator `payer` option is a third
path funded by the integrator. It signs and pays network fees and rent on
Metis, and it signs SPL-output JupiterZ orders to support rent while the
market maker pays network fees. DeBro supplies no integrator payer or referral.

The existing fixture path persists the first signed slot as the transaction ID
before dispatch. Its validation and reconciliation expect the taker as the
only signer and fee payer. An RFQ with an empty market-maker slot at index zero
has no usable transaction ID at the taker-signing boundary. The taker
signature cannot substitute for the first finalized signature. A future
authorized design needs a durable attempt bound to the provider request ID,
approved message commitment, blockhash and expiry, then independent evidence
of the finalized first signature, the full ordered signer set and all economic
effects. A lost or ambiguous response must keep reservations pending until
landing or complete-window absence is established. Nothing in Block B1
changes authorization, signing, submission or reconciliation.

### Read-only Jupiter order inspection

The isolated Block B2 diagnostic uses the Owner's explicitly supplied test
wallet and default Meta-Aggregator routing. The application quote route remains
taker-free. See [live evidence and router matrix](../evidence/jupiter-spot-quotes/ORDER_INSPECTION.md).
The inspected JupiterZ packets were v0 and lacked ALTs. They contained three
empty signature slots, with maker fee payer first, Jupiter rent payer second and
taker third. The fill terms and sampled ATA creation accounts matched the order.
The unfunded wallet prevented conclusion about runtime effects, and the
Token-2022 output rent estimate does not match Jupiter's reported amount.

Wire decoding and v0 account resolution preserve the original bytes, digest,
account ordering, signatures and metadata. General validation consumes that
resolved representation. Offline signing and reconciliation retain their
single-signer restrictions. No new live policy accepts any inspected order for
execution. Referenced lookup tables are fetched from Mainnet RPC only when the
packet names them. Owner, binary layout, slot and index checks reject malformed,
inactive, unresolved and newly extended-but-not-active entries. DeBro does not
manage tables or recompile provider transactions.

`@solana/kit` is pinned to 5.5.1, `@solana-program/token` to 0.9.0, and
`@solana-program/system` and `@solana-program/memo` to 0.10.0. Installed Privy
versions are Node 0.42.0 and React Auth 3.52.1. Jupiter's
[transaction version contract](https://developers.jup.ag/docs/swap/advanced/transaction-versions)
specifies `maxSupportedTransactionVersion=0` as a ceiling on order GET,
while v1 at ceiling 1 is limited to eligible non-gasless Metis orders. Future
v1 requires separately approved SDK and wallet capability changes, version-specific
wire and fee validation, RPC version negotiation and refreshed router and
gasless evidence. Current routes and diagnostic validators reject v1.

The quote service reuses same-bank public mint evidence in an in-memory cache
scoped to the Mainnet genesis, exact xStock mint, token program and decimals.
It holds at most 32 entries and coalesces at most 16 concurrent misses.
Provider quote display freshness, mint/Clock freshness, provider order expiry
and checked blockhash validity remain distinct. Scheduled activation invalidates
cached evidence, and a refresh failure does not return stale scales. A sell
conversion can enforce the independently observed raw balance as a hard upper
bound. Future Sell Max requires the raw balance directly. B2 does not use
scaled display quantities for execution or valuation.

### Funded unsigned Jupiter simulation

[Block B3 evidence](../evidence/jupiter-spot-quotes/FUNDED_SIMULATION.md) verifies
exact-message AAPLx and SPYx JupiterZ simulations with 10 native USDC and zero SOL.
A market maker funded signature and priority fees. A separate Jupiter wallet
funded 1,559,560 lamports for each 179-byte Token-2022 ATA, 71,120 lamports above
Jupiter's rent estimates. Native same-bank simulation balances and reviewed
CPI reconcile the raw input, net output and payer changes. An AAPLx discovery
packet instead assigned ATA rent to the taker despite reporting gasless.

Metis automatic sponsorship and its referenced ALT resolution were observed in
funded v0 orders. Its CPI and economic profile remains unsupported for
simulation. JupiterZ simulation verifies only the sampled packet effects and
does not verify provider signatures, successful managed execution or finality.
No simulation or inspection result is eligible for execution. Track DeBro
operation ID, provider request ID, original message commitment, taker signature,
provider signatures and finalized first signature independently.

### Offline transaction journal and reconciliation

The PostgreSQL journal and its forward migration store exact reviewed
approval terms, an input-account reservation and daily USD exposure in one
atomic transaction. The existing user lock and unique idempotency, provider ID
and message constraints remain in force. The new spend-account lock prevents
concurrent overspending across approvals. An identical safe retry returns the
original journal operation.

Before dispatch, a compare-and-set persists the pending attempt and the taker
signature in its reviewed position. Authorized provider slots may still be
empty. The final transaction signature can begin unknown. Provider receipts
and confirmed, unavailable, missing and ambiguous observations keep the hold.
Only independently verified finalized evidence can attach an unknown final
signature and settle. Unclaimed expiration releases the hold. Legacy claimed
expiration requires proof that the full relevant finalized window was searched.
The managed fixture has no such absence proof for an unknown final ID and
retains unresolved holds. The full approved USD exposure counts on the
reservation day and the day finality is observed.

Run `bash scripts/check-transaction-postgres.sh` to apply both migrations to
a disposable PostgreSQL cluster over a local Unix socket. See the
[C2 lifecycle and launch gates](../evidence/jupiter-spot-quotes/C2_TRANSACTION_LIFECYCLE.md)
for verified profiles, pending real-provider evidence and Owner decisions.

### Wallet amount review in progress

Portfolio reads remain Devnet-only and aggregate associated wallets; association is not selection or signing authority. No Mainnet wallet functionality is active. CoinGecko prices remain ineligible for portfolio valuation. The reader returns finalized SOL and native USDC balances as exact integer strings, per wallet and in aggregate. Frozen USDC is included only in total holdings; initialized accounts contribute to a potentially available amount that does not guarantee transaction execution. Catalog and xStock mint failures do not suppress cash balances; affected positions are unavailable. Mainnet’s public mint reader is separate from the Devnet user wallet reader.

The wallet reader shares the fresh Clock and conversion checks documented above.
Raw and unscaled amounts remain exact. Scaled portfolio values remain
ineligible for valuation.

### Devnet wallet selection and deposits

The authenticated broker session owns an in-memory wallet selection shared by Home, Portfolio and the account menu. One associated wallet is selected automatically; multiple wallets require a choice, and removed wallets cannot remain selected. Session teardown and identity changes discard the selection. Selection does not authorize signing. Selected-wallet SOL and potentially available USDC are shown separately from aggregate xStock holdings, with exact decimal-string formatting. A 60-second-old or failed snapshot is stale and cannot authorize deposit instructions.

The compact account menu copies only a currently verified associated wallet, independently of balance-read availability. Deposit actions remain disabled in deployed environments. The Owner authorized an experimental Privy funding preview only in Next.js development mode, on loopback hostnames, with `NEXT_PUBLIC_PRIVY_FUNDING_PREVIEW=true`, a valid session and a fresh verified selected wallet. It opens the SDK on Solana Devnet with manual funding as the default; other dashboard-configured funding methods may remain available. This is UI inspection only: do not use alternate methods, sign, pay or transfer. Closing the flow invalidates the existing portfolio query. The previous custom dialog remains removed. Withdrawals, trading and Mainnet financial activation remain unavailable. A separately approved Mainnet RPC configuration, wallet isolation and Human Owner activation are prerequisites.
