# DeBro — Agent Operating Contract

You are working in the new `debro-app` repository. **Do not reuse or migrate code from archived `debro-web`.** Work in small, independently testable increments.

## Read before changing code

1. [Brain index](docs/brain/README.md), then only the topic files relevant to the task.
2. [Security rules](docs/security/SECURITY_RULES.md).
3. [GitHub workflow](docs/GITHUB_WORKFLOW.md).

## Working agreement

- Normal DeBro tasks use scoped feature branches and PRs targeting **`development`**. Only after the Human Owner creates the hackathon branch `dev3`, hackathon tasks use `dev3/*` feature branches and PRs targeting **only `dev3`**. Include goals, acceptance criteria, evidence and explicitly excluded scope. Avoid unnecessary agents, layers, scaffolding or abstractions.
- Direct single-agent work is the default. The [Software Factory](.factory/workflow.md) is optional and used only when the Human Owner explicitly requests it. No mandatory orchestration, model assignments or separate agent approvals.
- Implement only the requested change. Do not initiate adjacent work, redesign architecture, change product policies, or edit `.factory/`, repository instructions or CI unless the Human Owner explicitly requests that exact change.
- Run focused checks for the feature or fix and its affected dependencies. For financial, authentication, security and migration changes, cover the affected trust boundaries and relevant negative/regression paths with safe fixtures or disposable databases. Do not retest unrelated application surfaces, rerun full local suites unnecessarily or launch review agents by default. Existing automated CI and security checks remain required.
- Report changed files, actual checks/results, reproducible defects, limitations and the commit SHA. Stop and report material scope, authority or safety blockers; do not turn observations into unrelated fixes.
- CI may **automatically merge normal internal PRs into `development`** after checks pass, subject to its file safety gate; heads containing `dev3` never auto-merge to `development`. Once `dev3` exists, only internal non-draft `dev3/*` PRs targeting `dev3` may auto-merge after the same checks and sensitive-file gate. Workflow, `AGENTS.md`, workflow documentation and security changes always require manual merge. Never bypass failed checks.
- Do not push directly to `dev3` or merge hackathon changes into `development` without Human Owner approval. Keep the hackathon worktree, Devnet-only wallets, secrets and deployment isolated from the normal app. This CI setup does **not** create `dev3`.
- **NEVER directly push or merge into `staging` or `main`.** Never create or trigger staging/production deployment, configure public domains, enable Mainnet execution or move money without explicit Human Owner authorization. This rule applies even if GitHub technically permits the action.
- The Human Owner manages GitHub branch settings, domains, production releases and Mainnet canary authorizations. There are intentionally no assumed server-enforced branch protections.
- Do not add, change or leak production secrets; never store user private keys. Development must not submit transactions to Mainnet.
- If a task encounters an unavailable capability, uncertainty about funds/authority, security issue or unclear decision, stop the affected operation and report the blocker. Never silently work around a gate.
- Notion contains human-approved product and architecture decisions; these curated GitHub documents are the operational instructions. Report meaningful conflicts instead of assuming older documents are authoritative.

## Maintenance

When replacing an implementation, remove superseded components, styles, helpers, imports, exports, translations and tests that are no longer used. Preserve shared functionality and update regression coverage. Do not retain dead code, commented-out implementations or unapproved parallel alternatives as backups. Git history is the backup.

## Current MVP invariants

- English-only launch UI with **i18n foundation from day one**; initial display currency USD.
- Solana Devnet development; **Jupiter V2 executes only on Solana Mainnet**. Use offline fixtures in development. Staging Mainnet is separately authorized, wallet-isolated and execution-default-off.
- DeBro charges **no proprietary commission** in the initial MVP: no Jupiter referral account/fee integration, no fee configuration UI. External network/provider fees still require validation.
- Privy authentication and wallets; exact-mint-verified xStocks assets; TradingView for informational charts; Jupiter as the only direct trading integration.
- No speculative multi-provider architecture, fee sponsorship, direct alternative trade provider, xChange/Jito/escrow, privileged custody or automated production trading.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
