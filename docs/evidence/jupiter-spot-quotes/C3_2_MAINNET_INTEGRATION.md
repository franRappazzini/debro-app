# C3.2 Mainnet investment integration evidence

PR #141 retains its `gecko` base and draft status. The implementation starts from
the reviewed C3.1 head `95f5be94455b930e5d136e50043f5a2ae8f00d74`. All fixtures
are synthetic or offline and the campaign is inactive.

## Reviewed behavior

- The isolated Preview requires the same public and server Privy app, exact
  server-authorized Owner, enrolled PostgreSQL database and pinned Mainnet
  genesis. Each balance or order checks the linked selected wallet. Exact ATA
  amounts are reduced by current journal holds. Portfolio discovery uses the
  reviewed mint registry and verifies current token program, decimals and
  quantity scale. Mainnet holdings never use the Devnet reference-price source.
- The ticket keeps indicative Jupiter quotes when editing an amount. The
  Owner can request a fresh taker-specific review for AAPLx when the read-only
  order control is on. Review shows exact settlement quantities, price and
  independently verified additional fees. Financial confirmation remains off.
- Real JupiterZ profiles are separate from C2 synthetic profiles. An existing
  destination needs maker and taker. Sponsored creation adds the reviewed rent
  payer. Sign-only validation preserves the original v0 message, taker position
  and every provider slot. The interactive harness tests both slot counts with
  empty and pre-signed provider slots using non-financial packets.
- PostgreSQL claims the attempt before dispatch and binds its exact taker and
  provider slots. Jupiter V2 execution returns correlation evidence. The server
  settles only independently finalized effects, with bounded address-history
  discovery when the final signature is missing. An incomplete, conflicting or
  ambiguous result keeps the hold. Address history cannot prove non-execution.

## Verification

| Check | Evidence |
| --- | --- |
| Unit tests | Wire and signature changes, canary environment and policy controls, existing and sponsored account profiles, RPC balances and effects, quote math, UI regressions and audit scope. |
| Disposable PostgreSQL | Four ordered migrations, explicit enrollment, atomic approval and reservation, one durable claim, restart, persisted signature, hold retention and settlement. |
| Intercepted Jupiter V2 | Exact request body and headers, optional lifetime, success, missing and malformed data, HTTP failures, rate limits and retained correlation signatures. |
| Production build and HTTP | Built with synthetic Privy configuration. Official SDK token verification, private HTML/RSC and API handling, and disabled canary endpoints. |
| Browser | Intercepted Mainnet portfolio and reviewed order responses. Tested Buy 50%, exact raw Sell Max, verified fees, disabled confirmation and mobile layout. [Buy review](c3.2/buy-reviewed.png) · [Sell Max](c3.2/sell-max-reviewed-mobile.png) |
| Strict audit | 12 high findings from the single reviewed Zod advisory graph and zero critical. The complete report remains visible. Development and protected Owner canary scopes accept the identical graph through December 24, 2026 UTC. |

## Remaining evidence

The [deployment runbook](../../security/GECKO_MAINNET_RUNBOOK.md) specifies the
Vercel, Neon, Privy and RPC handoff. The locally built app and fixtures do not
establish actual Privy multi-signer compatibility or funded Mainnet behavior.
The Owner must run the interactive harness, qualify the provisioned RPC metadata
and retention, and approve the proposed campaign independently. CoinGecko's
price unit convention still needs qualification before scaled holdings receive
an indicative USD value or a cross-provider price comparison. The full
existing-account buy and partial or maximum sell scenarios require funded
evidence under Block D.

No provider infrastructure changed and no real financial transaction was signed,
submitted, executed or broadcast.
