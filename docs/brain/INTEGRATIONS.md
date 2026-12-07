# Active integration contracts

Use documented provider APIs and existing adapters. This file describes current decisions, not every implementation milestone. Historical evidence remains under [jupiter-spot-quotes](../evidence/jupiter-spot-quotes/) and in the [pre-simplification integration record](https://github.com/franRappazzini/debro-app/blob/b94ee18f04acb3e087fd968fb647f78238da0236/docs/brain/INTEGRATIONS.md). Consult those only when a task needs their detail.

| Provider | Responsibility |
| --- | --- |
| Jupiter Swap API V2 | Sole direct swap provider: pricing, route and liquidity selection, provider fees, transaction construction and managed execution |
| xStocks Public Assets API | Issuer identity and exact asset/mint mapping |
| Privy | Exclusive authentication, sessions and embedded/external wallets through official SDKs |
| Solana RPC | Trusted chain identity, mint/account evidence, simulation and finality |
| CoinGecko | Indicative market and indexed portfolio data, not executable balance evidence |
| TradingView | Informational charts, not executable prices or settlement |

DeBro owns investment UX, exact consent, economic authorization, durable reservations, packet integrity, idempotency and reconciliation. Neon maintains durable financial lifecycle records. Privy authenticates, associates wallets and supports user-authorized signing. These boundaries serve product functionality, responsiveness, maintainability and concrete financial security; an existing implementation is not itself a security requirement.

## Jupiter: provider-first, bounded authorization

Keep `/order` → independently verified review → explicit user-wallet signing → `/execute` → finalized reconciliation. Jupiter owns routing, AMM mechanics and managed submission. DeBro does not implement its own routing engine or duplicate every downstream DEX ABI. Use documented instruction semantics and independently observed transaction effects to establish the authorized economics. Unknown or unverified effects touching protected accounts fail closed; an internal route variation is not by itself an authorization violation.

For each executable packet, verify the exact V0 message, trusted Mainnet genesis, resolved ALTs, authorized signers and payer, verified mints/token programs/account identities, exact raw input debit, net minimum output, native and provider fees, freshness and current policy limits. Inspect relevant top-level and inner instructions, simulate independently, verify protected token/lamport effects and reject unauthorized transfers or authority changes. Do not infer an undocumented account index. Where provider fees use dynamic accounts, identify the verified fee effect in the actual route simulation, validate its account identity and bounded authorization, bind it to the frozen review and require the same authorization at later boundaries. Do not trust an arbitrary transfer just because it is small.

Fixed-output RFQ retains strict economic and CPI identity. Managed ExactIn may have legitimate output/fee-amount variation within the same verified authorization, exact input and net floor. Validate each observation and finalized effects; preserve actual evidence, not artificial equality of variable liquidity effects. Default discovery may return Metis, JupiterZ, DFlow or OKX; support profiles whose enforceable protections can be independently established. Unknown authorization stays unsupported, with reasonable unsigned-order alternatives where available. Do not build speculative copies of router internals.

Auto slippage omits the request field and accepts Jupiter's returned tolerance when the packet and minimum output are independently verified. Show that tolerance and warn when it is high. Custom is exact 10–500 bps, subject to the applicable approved policy; do not silently widen it. Bind setting, quote and instruction floor to consent. DeBro has no own commission, referral account or integrator payer in the initial MVP. External fees and any provider-funded costs must be verified. Do not introduce fee sponsorship or a new execution provider without approval.

Use the [private Mainnet testing runbook](../security/GECKO_MAINNET_RUNBOOK.md) for the approved `gecko-mainnet` policy. No artificial trade amount, cumulative/daily notional cap, order-count campaign quota, prior-purchase requirement or environment authorization expiry applies to new persistent test trades. The selected wallet's verified available balance and the exact user-authorized packet determine the spend. Keep raw arithmetic, quote/order/blockhash freshness, consent, actual fee validation and idempotency. Initial general release guardrails remain separate decisions for staging/production and are not applied to private testing. A passing simulation is not finality or permission to trade.

## Durable transaction lifecycle

Reuse the journal, reservation, approval seal, dispatch claim and recovery implementation. Persist the exact reviewed packet and verified economic constraints before signing; prevent concurrent overspend and duplicate submission. Provider success and confirmed RPC status are not finalized settlement. Independently verify the finalized signature, message, accounts and actual effects before settling a reservation and receipt. Ambiguous or unresolved outcomes retain holds; no automatic resubmission or invented absence proof. Preserve historical evidence and existing commitments.

Test the affected lifecycle with realistic provider packet/trace structures, synthetic signatures and disposable PostgreSQL. Run `bash scripts/check-transaction-postgres.sh` where relevant. Read-only diagnostics on the isolated test branch are within the approved testing scope. Live execution requires the tester's own explicit confirmation and signature; agents do not trade. See [transaction lifecycle evidence](../evidence/jupiter-spot-quotes/C2_TRANSACTION_LIFECYCLE.md) and the runbook.

## Market data, xStocks and quantities

xStocks Stage/Development APIs map to Devnet, not DeBro's Mainnet staging branch. Verify the exact mint, network, Token Program, decimals and applicable mint/account extensions. Native USDC and xStock raw amounts remain exact integer atoms. Scaled UI Amount conversion uses verified mint multiplier and chain Clock, with scheduled changes and stale evidence handled conservatively. Never authorize from rounded display quantities; Sell Max uses the verified raw available balance. See [mint compatibility evidence](../evidence/jupiter-spot-quotes/MINT_COMPATIBILITY.md).

CoinGecko research uses the verified Mainnet registry and exact mint-specific market data, with source and freshness retained. Indexed wallet balances and indicative valuations are separate from verified on-demand spendable balances. Never use indicative prices or stale/indexed holdings as executable price or spending authority. Keep scheduled multiplier and stale valuation handling. TradingView runs in its existing isolated widget boundary.

Use taker-free indicative Jupiter quotes for ordinary display; executable review requires fresh wallet-specific evidence. Quote and mint expiry are separate. Display verified user-paid native costs in SOL when a USD conversion is unavailable; conversion is not an execution prerequisite. Preserve explicit provider costs without double counting. Keep request coordination and rate limits; do not invent new provider calls or expose API keys.

## Identity, wallets and environment

Use official Privy React and Node SDKs for session/authentication and wallet operations. Authenticate and authorize every protected server boundary; wallet selection and login do not authorize signing. The private deployment access boundary is separate from application user identity. Do not implement alternate custody/session systems. Never store user signing keys. Preserve session teardown and selected-wallet freshness checks.

Development remains Devnet with offline Jupiter fixtures. `gecko` is research/read-only for Mainnet. `gecko-mainnet` is an isolated private Preview with persistent user-authorized testing after the one-time transition and access verification. Multiple test logins and wallets are permitted through verified Privy association; keep the journal and portfolio scoped to the actual authenticated user and wallet. Staging and production are separately isolated and manually released. Deposits/withdrawals and any new financial activation require the applicable authorized policy; experimental Devnet funding preview is UI-only under its existing localhost gate. See [architecture](ARCHITECTURE.md), [security baseline](../security/SECURITY_RULES.md) and [runbook](../security/GECKO_MAINNET_RUNBOOK.md).
