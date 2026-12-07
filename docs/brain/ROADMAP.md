# Approved roadmap — rebuild of code only

1. **Phase 0 — context and governance:** curate Notion decisions into this Brain; introduce lightweight CI and the simple development PR workflow.
2. **Phase 1 — foundation:** minimal Next.js/strict TS, CI checks, i18n English catalog, environment isolation; independent Privy SDK/React compatibility spike.
3. **Phase 2 — design system and UX:** institutional responsive UI with clearly labeled demo data; early visual acceptance.
4. **Phase 3 — asset catalog and market information:** xStocks metadata, network-correct mint validation and informational TradingView charts.
5. **Phase 4 — identity and wallets:** secure Privy login, session, embedded and external wallet association/signing authority.
6. **Phase 5 — portfolio read-only:** on-chain holdings, balances, external transfers, stale/error states.
7. **Phase 6 — Jupiter trading:** offline contracts, V0 parser, signer/economic checks, durable intent/transaction lifecycle, then owner-approved limited Mainnet staging canaries.
8. **Phase 7 — staging QA:** end-to-end security, financial reconciliation, resilience, visual QA and explicit human acceptance.
9. **Phase 8 — production:** separate human-approved Mainnet production release, security/legal gates and monitoring.

**Redesign completion:** Issue #130 / Draft PR #131 completed the final responsive,
accessibility and design-system consistency pass after PR #129. This completion
does not authorize staging, Mainnet, production deployment or trading.

Ship each slice with observable functional acceptance and focused evidence. Prioritize working buy/sell and the current MVP over speculative router coverage or future features. Implement only the current slice and real dependencies; don't prebuild later modules. Use independent routine development actions and eligible PR merge paths in AGENTS.md; no mandatory Issue or additional review loop. `staging` and `main` are never merged or deployed autonomously by agents.
