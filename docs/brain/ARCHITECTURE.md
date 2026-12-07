# Architecture and environments

## Approved baseline
- Simplicity is a delivery requirement: use the smallest coherent implementation and existing provider SDKs; no speculative layers or duplicate validation engines. Preserve concrete authorization, money and data integrity controls. If a design repeatedly blocks the requested outcome, simplify within the approved scope rather than adding special cases.
- Next.js App Router, strict TypeScript, Node.js, Vercel, Neon/PostgreSQL.
- Small **modular monolith**. Keep clear domain boundaries but avoid speculative services, providers and abstraction layers.
- External APIs, credentials, authorization and financial rules are server-side. User-facing data must be labeled as demo, stale, unavailable or live accurately.
- Client-side wallet authorization does not replace backend authentication, intent validation, transaction inspection or on-chain reconciliation.

## Three distinct environments
| Branch | Solana | External behavior | Permissions |
| --- | --- | --- | --- |
| development | Devnet | xStocks Development/Stage Devnet as appropriate; Jupiter deterministic fixtures/mocks only | No transactions to Mainnet |
| gecko | Devnet wallet / Mainnet public market data | Indicative data and authorized read-only diagnostics | No financial execution |
| gecko-mainnet | Mainnet isolated private Preview | Persistent supported buy/sell for the Owner's test logins and verified selected wallets | Automatic branch deployments after integration; tester explicitly authorizes every transaction |
| staging | Mainnet | xStocks Mainnet data, real Jupiter; separate staging DB/Privy/wallets/secrets | Financial execution **off by default**, per-campaign manual canary approval |
| main | Mainnet | Production systems and keys, strictly isolated from staging | Human Owner production release and trading activation |

**Critical:** The xStocks **Stage API maps to Devnet**; this is unrelated to DeBro's **staging branch on Mainnet**. Never compare a Devnet xStock mint with Jupiter Mainnet routes.

Validate trusted Solana RPC cluster/genesis identity, exact token mint, decimals and program on the server. Misconfigured endpoints, stale quotes and unexplained token effects must fail closed. No production or real-money deploys triggered by agents; owner manages domains/releases.

Development may test Solana-native modules and deterministic Jupiter response/transaction fixtures; **it cannot establish Jupiter real execution compatibility**. Live route coverage, signing and settlement must be approved and demonstrated separately on Mainnet staging with limited funds, monitoring and reconciliation.

## Private Mainnet testing

`gecko-mainnet` is an isolated private Mainnet testing Preview. The Owner approved replacing D4-A with persistent buy/sell testing: no campaign window, notional/operation-count cap, prior acquisition requirement, fixed DID or fixed wallet. Use the isolated Privy app's authenticated session and its currently selected, server-verified associated Solana wallet. Keep user/wallet data isolation, available-funds checks, fresh transaction evidence, exact consent and finalized settlement. Deployment protection must cover the custom branch alias and generated URLs before the new policy activates. The runtime still requires matching app identity, finalized RPC genesis and database enrollment. See the [private testing runbook](../security/GECKO_MAINNET_RUNBOOK.md) for transition and configuration. Staging and production retain separate manual activation.

## Investment lifecycle

Jupiter owns route discovery and managed execution; DeBro owns the user's consent and independently verified bounded effects. Use the current integration contract. Do not add router-specific parsers or independent mechanisms unless necessary to prove a concrete authorization invariant. Tests should demonstrate the requested complete flow, not merely internal helper behavior.

The transaction journal owns binding review commitments, durable approval,
spend-account holds, submission claims and finalized reconciliation. The canary uses the same journal with its own policy and live evidence profile. Normal indicative screens continue to issue taker-free quotes.
Independent wallet, network, price and security evidence must be verified
server-side before future activation. The [C2 lifecycle record](../evidence/jupiter-spot-quotes/C2_TRANSACTION_LIFECYCLE.md)
covers concurrent reservations and managed transactions whose first signature
arrives after the taker signs.

## Approved identity direction — login-first broker

Privy is mandatory and exclusive for authentication, sessions and wallets. Use
`@privy-io/react-auth` on the client and `@privy-io/node` for server identity/session
verification, through their officially supported APIs. Internal adapters delegate
to those SDKs; they do not implement another authentication provider, independent
JWT verifier, refresh-token mechanism or replacement session system. Do not use the
deprecated `@privy-io/server-auth`. Unsupported requirements must be reported.

- Users authenticate before accessing the broker. A returning user with server-verified
  access authority receives authenticated server content without a login-screen flash.
  An unresolved/refreshing session shows a neutral state and exposes no private data.
- Server verification gates protected pages/RSC payloads, data access, APIs and Server
  Actions. Client readiness, a layout check, Proxy routing and cookie presence alone
  are not authorization. Login/session-recovery/callback entry points remain narrowly public.
- Keep small provider-independent identity/session and wallet interfaces owned by DeBro.
  Concrete Privy adapters translate SDK calls, types and errors at the boundary; domain
  logic must not depend on Privy types. Implement these only when the integration needs
  them; no generic provider router. Authentication does not authorize transaction signing or unrelated message signing.
- With Cache Components enabled, read sessions at request time behind Suspense with a
  neutral public fallback. Do not share-cache credentials, authorization decisions or
  private content, or place tokens in cache keys/tags. Reauthorize sensitive operations;
  logout/account changes must clear retained client/router state too.
- Persistence, refresh, expiry and logout require end-to-end validation. Do not infer
  immediate token revocation from local logout or mint a longer-lived application
  session to bypass the provider's refresh limitations.

[Phase 1B.1 remediation](../spikes/phase-1b1/README.md) retains historical
peer-selection and security evidence. The Owner manually merged the temporary
[development-only Zod exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) in
[PR #30](https://github.com/franRappazzini/debro-app/pull/30). The next authentication
slice uses official SDK adapters, request-time server checks on every brokerage
page/RSC and API, and neutral client recovery through Privy cookies. Email,
Google and Solana-only wallet login are Owner-approved. See [authentication evidence](../evidence/privy-auth/README.md)
for actual test coverage and live-validation limits.

The prepared branch uses root Kit 8.6.0, which does not satisfy Node SDK 0.42.0's
optional Kit 5 peer. Authentication verification/build tests do not validate Kit
wallet/signer interoperability. Only wallet-ownership sign-in messages are authorized; no transaction signing,
balance or Mainnet work is enabled, and no dependency peer overrides have been added.
