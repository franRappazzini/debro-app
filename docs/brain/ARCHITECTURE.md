# Architecture and environments

## Approved baseline
- Simplicity is a delivery requirement: use the smallest coherent implementation and existing provider SDKs; no speculative layers or duplicate validation engines. Preserve concrete authorization, money and data integrity controls. If a design repeatedly blocks the requested outcome, simplify within the approved scope rather than adding special cases.
- Next.js App Router, strict TypeScript, Node.js, Vercel, Neon/PostgreSQL.
- Small **modular monolith**. Keep clear domain boundaries but avoid speculative services, providers and abstraction layers.
- External APIs, credentials, authorization and financial rules are server-side. User-facing data must be labeled as demo, stale, unavailable or live accurately.
- Client-side wallet authorization does not replace backend authentication, intent validation, transaction inspection or on-chain reconciliation.

## Environment boundaries
| Branch | Solana | External behavior | Permissions |
| --- | --- | --- | --- |
| development | Devnet | Active post-hackathon web target. xStocks Development/Stage and offline Jupiter fixtures. | No Mainnet financial activity or new live provider activation |
| gecko | Devnet wallet / Mainnet public market data | Existing research environment | Read-only; outside the migration |
| gecko-mainnet | Mainnet isolated Privy-authenticated Preview | Frozen hackathon branch; existing supported buy/sell and provider-native funding remain governed by the runbook | No migration PRs; user explicitly authorizes every transaction and funding flow |
| dev3 | Devnet | Existing separate test environment | Outside the migration |
| staging | Mainnet | xStocks Mainnet data, real Jupiter; separate staging DB/Privy/wallets/secrets | Financial execution **off by default**, per-campaign manual canary approval |
| main | Mainnet | Production systems and keys, strictly isolated from staging | Human Owner production release and trading activation |

**Critical:** The xStocks **Stage API maps to Devnet**; this is unrelated to DeBro's **staging branch on Mainnet**. Never compare a Devnet xStock mint with Jupiter Mainnet routes.

Validate trusted Solana RPC cluster/genesis identity, exact token mint, decimals and program on the server. Misconfigured endpoints, stale quotes and unexplained token effects must fail closed. No production or real-money deploys triggered by agents; owner manages domains/releases.

Vercel branch deployment eligibility and variable scope are documented in the [GitHub workflow](../GITHUB_WORKFLOW.md#deployment-boundaries).

Development may test Solana-native modules and deterministic Jupiter response/transaction fixtures; **it cannot establish Jupiter real execution compatibility**. Live route coverage, signing and settlement are demonstrated by user-authorized tests in the approved gecko-mainnet environment. Staging and production require separate release and activation approval.

## Preserved Mainnet MVP deployment

`gecko-mainnet` is an isolated Mainnet MVP testing Preview. The Owner approved replacing D4-A with persistent buy/sell testing: no campaign window, notional/operation-count cap, prior acquisition requirement, fixed DID or fixed wallet. On 2026-12-08 the Owner intentionally disabled Vercel Deployment Protection and approved Privy-only access for all authenticated users (#210); the branch alias and generated URLs may be internet-reachable. The Privy-authenticated Preview also uses Privy's provider-native funding modal for the selected wallet; method and asset availability follow the isolated Privy app configuration. Use the isolated Privy app's authenticated session and its currently selected, server-verified associated Solana wallet. Keep user/wallet data isolation, available-funds checks, fresh transaction evidence, exact consent and finalized settlement. Protected pages and APIs must still enforce verified Privy sessions and server-side wallet/operation authorization; no anonymous protected access or public diagnostic proxy. The runtime requires matching app identity, verified RPC genesis and database enrollment. See the [Mainnet testing runbook](../security/GECKO_MAINNET_RUNBOOK.md) for current configuration. Staging and production retain separate manual activation.

## Investment lifecycle

Jupiter owns route discovery and managed execution; DeBro owns the user's consent and independently verified bounded effects. Use the current integration contract. Do not add router-specific parsers or independent mechanisms unless necessary to prove a concrete authorization invariant. Tests should demonstrate the requested complete flow, not merely internal helper behavior.

The transaction journal owns binding review commitments, durable approval,
spend-account holds, submission claims and finalized reconciliation. The canary uses the same journal with its own policy and live evidence profile. Normal indicative screens continue to issue taker-free quotes.
Verify current wallet, network and authorization evidence server-side; reuse valid evidence and refresh when relevant state or expiry requires it. The [C2 lifecycle record](../evidence/jupiter-spot-quotes/C2_TRANSACTION_LIFECYCLE.md)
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

## Provider-first development

Use configured MCP tools and official SDKs/documentation for the relevant provider, not an IDE-specific workflow. The integration contract defines current responsibilities and financial invariants; the implementation may be simplified within them. Consult package.json and the lockfile for actual dependency versions. Historical compatibility spikes and the [authentication evidence](../evidence/privy-auth/README.md) describe past checks, not current restrictions. The [Privy exception](../security/PRIVY_DEVELOPMENT_EXCEPTION.md) remains narrowly scoped and time-bounded.
