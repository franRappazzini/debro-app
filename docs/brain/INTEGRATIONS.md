# Active integration contracts

Use configured provider MCP tools, official documentation and existing SDKs. Verify actual API contracts and runtime behavior; use an authorized fallback if an MCP is unavailable. Historical evidence under [jupiter-spot-quotes](../evidence/jupiter-spot-quotes/) is reference material, not a mandatory implementation.

| Provider | Responsibility |
| --- | --- |
| Jupiter Swap API V2 | Pricing, route/liquidity selection, provider fees, transaction construction and managed execution |
| Privy | Exclusive authentication, wallet association and explicit user-authorized signing |
| Solana RPC | Trusted chain, mint/account state, relevant simulation and finality |
| xStocks Public Assets API | Issuer identity and exact asset/mint mapping |
| CoinGecko | Current indicative market prices and valuations where configured |
| TradingView | Separately labelled informational charts |
| SEC EDGAR | Company fundamentals and filings for supported issuers |
| Neon/PostgreSQL | Durable consent, reservations, operation state, recovery and receipts |

DeBro owns the investment experience, exact economic authorization, packet integrity, idempotency and independent reconciliation. Keep the monolith and prefer provider capabilities over recreating their engines.

The [web market-data migration](../jupiter-market-data-migration.md) evaluates Jupiter Price V3 and Tokens V2 for indicative data. The active adapter stays on CoinGecko until an Owner-approved cutover. Confirm exact-mint coverage and price units, organization quota and cross-environment coordination, and display, cache, retention and attribution rights before activation. Keep Swap V2 execution and private wallet data outside the migration.

## Privy — identity, wallets and funding

Privy is the exclusive identity, wallet association and signing provider. In the Privy-authenticated Mainnet Preview, both Deposit entry points use Privy's supported Solana `useFundWallet` modal for the exact selected, server-verified associated wallet. Let Privy render the method chooser and configured user experience. Do not add a DeBro receive dialog, force `defaultFundingMethod: manual`, or promise methods or assets the isolated Privy app does not enable. Funding is user-initiated and provider-owned: DeBro does not sign funding transfers, initiate outgoing transfers, sponsor funding, implement fiat or bridge logic, or change account-wide provider settings. Modal exit, cancellation or error is not deposit or settlement evidence. Refresh only through the existing verified, wallet-scoped portfolio path, bounded to one request per exit and without completion polling.

## Jupiter — provider-first trading

Preserve the existing Swap V2 managed /order and /execute path and the existing external-wallet /build path. Keep taker-free indicative pricing separate from wallet-specific executable review. Jupiter selects routing, liquidity and provider cost structure; do not reproduce downstream DEX mechanics or restrict routing to an observed fixture. Use documented program semantics and verified transaction evidence to establish wallet-facing protections.

For each executable packet, establish trusted chain, exact reviewed V0 message and resolved lookup tables, verified mints/programs/account identities, authorized signers and payers, exact total input debit, enforceable minimum net output, provider/network/rent costs, relevant wallet effects and actual expiry. Inspect relevant instructions/CPI and independently simulate where required to establish these effects. Reject unauthorized transfers, authority changes, unknown authorization and unverified protected effects. A successful simulation alone is not proof of enforceable execution bounds. Do not require unrelated internal route semantics or equality of legitimate variable liquidity effects.

Support documented legitimate Metis, JupiterZ, DFlow and OKX profiles when the authorization and executable protections can be established. Resolve maker, fee payer, rent payer, sponsor and fee-recipient roles from documented contracts and packet evidence, not previously observed addresses or arbitrary response claims. Preserve canonical program and mint identities. Support legitimate input/output fee denominations and provider gasless costs; distinguish verified amounts from estimates and avoid double counting. Fixed-output RFQ must preserve its authorized economics; managed ExactIn may vary within exact debit and enforceable net output floor. Unknown authorization stays unsupported; attempt reasonable alternatives for recoverable unsigned failures, bounded by real lifetime, capacity and cancellation.

Auto slippage follows the provider recommendation when the effective floor and tolerance are verified and disclosed; warn about unfavorable execution conditions. Custom 10–500 bps is exact; never silently widen it. Preserve approved consent and exact raw quantities. No DeBro commission/referral, integrator payer, DeBro-funded sponsorship or automatic funding transfers without separate approval.

## Lifecycle and responsiveness

Indicative quote → executable Review → user consent and durable reservation → Privy signing → validate exact signed packet and claim dispatch → Jupiter /execute → independent finalized reconciliation.

Reuse the journal and valid reviewed evidence. Refresh only when actual expiry, relevant state changes or a concrete authorization check requires it. Avoid redundant auth, simulation, RPC and database work. Do not extend freshness artificially. Keep verified available funds and reservation state, exact consent and signed-message integrity, single dispatch and historical recovery. Provider success or confirmed status is not finalized settlement. Ambiguous submissions retain holds; no blind redispatch or fabricated absence proof. Independently verify finalized signature, message, accounts and actual effects before settling.

Respect actual provider account capacity and retry headers across instances. Keep bounded abuse protection and prevent ordinary polling from starving trading actions; do not impose trade-count quotas or needless artificial pacing. Display user-payable SOL costs even if indicative USD conversion is unavailable; conversion is not a trading prerequisite. Measure actual user-path latency separately from provider response time. Use realistic integrated fixtures and disposable PostgreSQL (bash scripts/check-transaction-postgres.sh); use authorized read-only provider evidence when available. Only users sign and authorize live trades.

## Asset, portfolio and identity

Use the verified asset registry and exact mint/network, token program, decimals and applicable extensions. xStocks Stage/Development API maps to Devnet, not Mainnet staging. Use exact integer raw atoms and verified Scaled UI Amount multiplier/Clock, including scheduled changes. Never authorize spending from rounded display values.

Solana RPC supplies authoritative wallet quantities; CoinGecko supplies indicative market prices and valuations, never executable balances. Finalized settlement effects update shared portfolio state with exact amounts, idempotency and response ordering. Separate verified spendable funds from total holdings, including non-ATA holdings; support legitimate spendability using documented provider capabilities. Never silently consolidate or transfer tokens. Show real stale/unavailable/insufficient states, not mock values. Use actual selected-wallet funds for Sell Max.

Authenticate every protected request with official Privy SDKs; bind server-verified wallet association to the current user/session and exact operation. Login is not signing authority. Reuse request-scoped authorization without share-caching identity or secrets. Keep wallet selection, logout and state isolation correct.

## Environment policy

The [Development Mainnet contract](../development-mainnet.md) defines the target Preview profile, isolated resources and separate Owner gates for wallet reads, market data and trading. The current Development behavior remains Devnet plus offline fixtures until the corresponding cutover is approved. The [Development financial policy review](../security/DEVELOPMENT_MAINNET_POLICY.md) records the separate decisions for access, wallets, exposure, and recovery. The read-only `gecko` environment stays outside this migration. The [Mainnet runbook](../security/GECKO_MAINNET_RUNBOOK.md) governs existing user-initiated testing on frozen `gecko-mainnet`. No fixed DID, wallet, acquisition requirement, campaign time, amount or count cap applies there. Keep verified Privy authentication and server-side authorization, available funds, freshness, consent, economic protections and recovery. The Owner permits internet-reachable Preview URLs without Vercel Authentication or a separate tester allowlist for that existing deployment. Its access approval and dependency audit exception stay scoped to their existing contexts. Staging and production remain separately isolated and manually activated.
