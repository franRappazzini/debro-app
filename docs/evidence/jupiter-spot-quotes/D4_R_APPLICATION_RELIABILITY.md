# D4-R application reliability and settlement

## Incident and baseline

The remote `gecko-mainnet` branch and merged [PR #160](https://github.com/franRappazzini/debro-app/pull/160) both resolved to `f7a8765a40e1e57f5ae4289ded2e48314f8d3694` before implementation. This review is linked to [the Jupiter Spot Trading issue](https://github.com/franRappazzini/debro-app/issues/140).

The Owner reported that the first successful direct AAPLx investment left operation `c6715fc7-7117-4f5c-bfc2-78ead90a6123` pending with a held reservation, a dispatch claim, a successful Jupiter report and at least ten unsuccessful recovery attempts. The ticket used Privy's embedded sign-only integration. Portfolio displayed 8 available USDC and an AAPLx holding without a valuation.

### Independently observed Mainnet evidence

Public RPC `https://api.mainnet-beta.solana.com` returned the same finalized slot and successful result for `getTransaction` in `base64` and `jsonParsed` with `maxSupportedTransactionVersion: 0`, and `getSignatureStatuses` with `searchTransactionHistory: true`. A separate finalized `getMultipleAccounts` read returned both referenced lookup tables at slot 477439170. Resolving the V0 message against those tables reproduced the finalized loaded addresses and the parsed account identities, signer flags and writable flags. The Ed25519 transaction signature verified.

| Field | Observed |
| --- | --- |
| Transaction signature | `CEsLZUGuy92HR2BFNKEca1wqcLJoPGYYWPv98yotMrk3NXf8DLooMcP821cZPT6rq8jQH1DqHSxaPxL6QG4KD8W` |
| Finalized slot and block time | 477427208 · 2026-12-04 15:39:01 UTC |
| V0 message SHA-256 from finalized wire | `e0192bad65ecf3ffe34a24b857ad0a61b3740a4407d8fb182f9fdb324382b4d6` |
| Input and output | 1,000,000 native USDC atoms debited · 286,420 AAPLx atoms credited |
| Owner-reported approved output terms | 286,421 expected atoms · 283,556 minimum atoms |
| Native cost | 5,159 lamports network fee · 1,559,560 lamports account setup · 1,564,719 lamports total wallet debit |
| Post-transaction wallet balances | 9,000,000 native USDC atoms · 40,653,342 lamports |

The parsed route debited 999,000 and 1,000 USDC atoms through two token CPIs. The Token-2022 transfer credited 286,420 AAPLx atoms. The ATA setup trace created the destination for the expected wallet and mint. The repository fixture retains the relevant public RPC fields and omits unrelated logs and rewards. The reported approval terms and chain evidence come from separate sources. The fixture does not establish the private journal's approved message, slot bounds or economics commitment. [Public transaction](https://explorer.solana.com/tx/CEsLZUGuy92HR2BFNKEca1wqcLJoPGYYWPv98yotMrk3NXf8DLooMcP821cZPT6rq8jQH1DqHSxaPxL6QG4KD8W) · [RPC fixture](../../../tests/fixtures/d4-r-finalized-mainnet.json)

## Confirmed causes and fixes

- **Finalized V0 rejected by both recovery paths.** Solana Kit 5.5.1 returned the wire JSON number `0` as `0n` in both transaction encodings. The direct check rejected it and wallet-history discovery skipped it. The regression replays the three real RPC response envelopes through Kit. Recovery accepts the two observed representations of V0 and rejects other direct-response versions or encodings. Kit leaves indexed CPI fields as numbers and returns slots and fees as bigints. Settlement keeps lamports and token atoms exact.
- **Recovery errors lost their meaning.** The direct catch turned failed validation into an unavailable signature. Recovery checkpoints now distinguish temporary provider failure, pending finality, unsupported response, incomplete evidence, deterministic validation failure and conflicting finalized effects. Temporary failures back off. Deterministic failures stop at an incident or conflict with the reservation held. Existing retry checkpoints remain readable. Status re-reads the durable row when another instance wins a recovery or settlement write.
- **Saved economics still govern settlement.** The test covers a one-atom difference from the expected output while maintaining the approved minimum. Original wire message, signer slots, lookup identities, slot checks, authorized debit, fee, setup cost and protected account effects still gate success. In one PostgreSQL transaction, settlement records independent actual effects and changes the reservation from held to settled. The existing one-shot dispatch and CAS checkpoint remain in use.
- **Mainnet excluded holdings from pricing.** The Mainnet query explicitly suppressed Devnet issuer quotes and the registry initialized a null display price. CoinGecko coin and RWA data remain useful for research. Their xStock Scaled UI Amount price basis remains undocumented for valuation. The new Mainnet estimate uses the documented Swap V2 `inUsdValue` for exactly one unscaled token, requested by verified mint with the amount expressed in raw atoms and no taker. The requested unit fixes the price basis independently of the multiplier. Market value uses unscaled quantity times USD per unscaled token. Display price divides by the effective mint multiplier to match the displayed quantity. USD comes from Jupiter's USD field, without a USDC peg assumption.
- **Refresh and navigation exposed conflicting states.** Home, Discover and asset detail share market query state and retain usable stale evidence with a visible status. The asset ticket can check saved orders while research data loads. Home, Portfolio and wallet balances use one session-owned portfolio query with one polling observer. Partial responses reuse the previous snapshot only for the same verified network and wallet set. Staleness limits use of wallet data for financial actions. A verified Privy session change resets the query client even when the user ID stays the same. Superseded work is canceled and a terminal order updates the portfolio query. A pending order stays observable across navigation and reload. Dismissing a terminal order is remembered in the current browser tab.
- **Portfolio coverage and request budget.** The same path covers AAPLx, NVDAx, TSLAx, SPYx and QQQx. Other verified holdings can still appear without estimated values. A total or allocation requires all holdings to have compatible evidence. Estimates use optional requests through the isolated PostgreSQL Jupiter rate limit, with per-mint coalescing and a 60-second warm-instance cache. A last-known price can be shown as stale for up to 15 minutes, then it expires. A failed quote cannot delay read-only balances. Provider availability and cache warmth across serverless instances will affect live quote coverage.

## Documentation and dependency contracts

No dependency or lockfile changes. The checked lockfile pins Solana Kit, RPC and RPC transformers 5.5.1, Privy React Auth 3.52.1, Privy Node 0.42.0, TanStack React Query and Query Core 5.108.4, Next.js 16.4.6, React 19.3.0, and Postgres.js 3.4.9. Tests ran under Node 26.13.1.

| Consulted source | Decision |
| --- | --- |
| Solana documentation MCP, installed Kit RPC declarations, default commitment transformer and numeric response transformer | Used a Kit transport replay in addition to direct JSON-RPC. Kit strips the explicit finalized commitment at the transport boundary because finalized is the RPC default. Base64 supplies loaded addresses and wire bytes. Parsed data supplies account identity flags and parsed CPI. [getTransaction](https://solana.com/docs/rpc/http/gettransaction) · [getSignatureStatuses](https://solana.com/docs/rpc/http/getsignaturestatuses) |
| Jupiter documentation MCP, Swap V2 order/execute contract and existing adapter | Treat a reported signature as lookup evidence and use independent finality. Derive an unscaled-token USD estimate from the exact order input and its USD value. The Price API documentation does not specify xStock scaled price denomination. [Get Order](https://developers.jup.ag/docs/api-reference/swap/order) · [Order & Execute](https://developers.jup.ag/docs/swap/order-and-execute) · [Price API](https://developers.jup.ag/docs/price) |
| xStocks documentation MCP, Solana Token-2022 Scaled UI Amount guide and local mint decoder | Preserve raw atoms and exact decimals separately from the on-chain effective multiplier and display. [xStocks multipliers](https://docs.xstocks.fi/developers/multipliers) · [Scaled UI Amount integration](https://solana.com/docs/tokens/extensions/scaled-ui-amount/integration-guide) |
| CoinGecko documentation MCP and current CoinGecko adapter | Preserve the authenticated research feed and its provenance. The documented token price endpoints did not establish scaled denomination for these observations. [CoinGecko token price contract](https://docs.coingecko.com/reference/onchain-simple-price) |
| Privy documentation MCP and installed Solana `useSignTransaction` declaration | Preserve DeBro confirmation and the embedded per-request presentation setting. The external-wallet confirmation path and Privy security prompts remain in use. [Privy Solana sign-only contract](https://docs.privy.io/wallets/using-wallets/solana/sign-a-transaction) |
| TanStack official guides and installed Query Core | Consume the cancellation signal, retain authorized data during refetch, partition private state by verified session and invalidate the shared portfolio query at order transitions. [Query cancellation](https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation) · [Important defaults](https://tanstack.com/query/latest/docs/framework/react/guides/important-defaults) |
| Next DevTools documentation MCP, bundled Next.js Fetching Data, Error Handling and `use client` docs | Preserve request-time authentication and the existing shell. Isolate expected market and recovery read failures from the full-page error boundary. |
| Repository Brain, security rules, deployment runbook and DeBro design system | Keep the protected Preview boundaries, user consent, existing ticket, shared tokens and standard responsive shell. [Design system](../../design-system/README.md) · [Preview runbook](../../security/GECKO_MAINNET_RUNBOOK.md) |

## Browser evidence

The normal application components ran on a disposable Next.js build. The browser used a synthetic Privy login and sign-only wallet plus fixture responses at the HTTP boundary. Explicit review, duplicate clicks, wallet byte validation, processing, delayed status, navigation, reload, completion, cache invalidation, and terminal dismissal ran through the application UI. The database suite exercises the real journal and settlement service separately. A simulated browser success does not establish a live deployment result.

| State | Desktop | Mobile |
| --- | --- | --- |
| Normal ticket | [1440px](d4-r/ticket-desktop.png) | [390px](d4-r/ticket-mobile.png) |
| Processing | [1440px](d4-r/processing-desktop.png) | [390px](d4-r/processing-mobile.png) |
| Extended processing | [1440px](d4-r/checking-desktop.png) | [390px](d4-r/checking-mobile.png) |
| Verified completion | [1440px](d4-r/success-desktop.png) | [390px](d4-r/success-mobile.png) |
| Unsubmitted expiry | [1440px](d4-r/expired-desktop.png) | [390px](d4-r/expired-mobile.png) |
| Portfolio | [1440px](d4-r/portfolio-desktop.png) | [390px](d4-r/portfolio-mobile.png) |

## Verification results

| Check | Result |
| --- | --- |
| `npm test` | 392 passed, 2 skipped. The skipped entries require a disposable PostgreSQL instance. |
| `bash scripts/check-transaction-postgres.sh` | 92 passed. Includes a one-atom-below-expected fill, simultaneous recovery of a claimed direct investment with execution disabled, repeated status and reservation release, and a below-minimum result that remains held. |
| `npm run lint`, `npm run typecheck`, `npm run build` | Passed. The build used synthetic identity configuration. |
| `DEBRO_HTTP_FIXTURE_PORT=3206 node scripts/check-auth-http.mjs --skip-build` | 140 offline checks passed, including cache-scope verification, unauthorized market reads, HTML/RSC isolation, and invalid canary startup. |
| Offline browser lifecycle | Passed on the real ticket and Portfolio. Coverage includes slow out-of-order preview responses, an intermittent status failure, duplicate confirmation, navigation and reload, stale portfolio data, 8 to 9 available USDC, and expired dismissal across reload. |
| Scoped dependency audit | Development and protected Preview accepted the same 12 existing high findings under the authorized Privy/Zod exception through 2026-12-24 UTC. Strict audit rejected those 12 high findings. Zero critical findings. |

To reproduce the browser lifecycle, start `node scripts/serve-discover-fixture.mjs --signing`. Set its synthetic cookie in an Orca tab on the local fixture origin. Run `node scripts/check-investment-browser.mjs <page> --canary --signing --lifecycle`. The browser records the viewport and checks that each primary status action has a visible label. Use `DEBRO_BROWSER_EVIDENCE_DIR` to write captures to a separate folder.

## Owner recovery procedure after a reviewed read-only deployment

1. Verify the protected Preview reports the reviewed SHA and uses the original isolated Neon database, dedicated Privy app and Mainnet RPC. Keep `DEBRO_CANARY_READ_ONLY=true`. Verify approval, reservations for new orders, signing, execution and signing harness are off. Leave the prior authorization window closed. Keep order preparation off. Use an existing Owner-authorized balance read setting only to verify the Portfolio.
2. Sign in as the enrolled Owner and open `/assets/aaplx?network=mainnet`. The ticket's authenticated same-origin `current` status read finds the existing held intent. Further `status` reads poll that operation. The deployment reads the existing approval and submitted signer slots from Neon and the two finalized RPC encodings and status from Mainnet. If a prior retry is still cooling down, allow that checkpoint's recorded backoff to elapse. The expected user action is to wait for verification.
3. Verify the same operation ID and public signature in a read-only Neon inspection. Success requires journal status `finalized`, reservation `settled`, and reconciliation kind `finalized-success` with slot `477427208`, input `1000000`, output `286420`, fee `5159`, and account setup `1559560`. Verify the unchanged dispatch claim and that there was exactly one dispatch. Where balances are available, refresh Portfolio after finalization and verify 9 USDC available, the remaining SOL, and the AAPLx holding. The indicative estimate can vary with market freshness.
4. If status is still pending, inspect the recovery checkpoint's revision, `status`, `problem`, `reported.status`, attempts, next retry time and conflict code. Temporary RPC or pending-finality outcomes can recover through normal observation. Unsupported, invalid or conflicting evidence needs investigation with the hold intact. Stop on an unexpected signer commitment, slot, effect, or environment. Keep all investigation read-only.

If the approval must be compared, the minimum useful Owner-side evidence is the pending row's approved message SHA-256 and a boolean for exact match to the independently finalized message hash above, the count and occupied bitmap of the submitted signer slots and an equality boolean for each occupied slot, its recorded first slot and the recovery target bounds, and booleans for each reviewed ALT index/address mapping matching finality. Compare the approved balance-effect commitment with the independently reconstructed managed-effect commitment using its saved terms and plan. Supply the equality result and, only if needed, the sanitized planned input, minimum output, fee, rent, and CPI setup/route indexes and first disputed field. The finalized wire is public evidence only. Never export private keys, access tokens, database URLs, account secrets, provider request IDs, approval payloads, original transaction bytes, or full journal rows.

The code and public RPC evidence were verified offline. The private Neon row has not been inspected or changed. Its final state remains unverified, and live five-mint valuation on the protected Preview is still pending Owner review. No new signature, request to execute, journal intervention, deployment, merge, or configuration change occurred during D4-R.
