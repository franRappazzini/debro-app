# DeBro — Agent Operating Contract

Build a functional, responsive, maintainable product with concrete financial security, not a framework for future work. DeBro is a small modular monolith. Do not reuse archived `debro-web` code.

## Default: one agent, simple delivery

- Read this file, [security baseline](docs/security/SECURITY_RULES.md), [GitHub workflow](docs/GITHUB_WORKFLOW.md) and only the relevant [Brain](docs/brain/README.md) topic. Historical evidence is reference material, not another task list.
- Understand the outcome and choose the smallest coherent implementation. Prefer provider capabilities, official SDKs and documented contracts. Existing implementation details are not security requirements by themselves; preserve safeguards against concrete risks. Prefer coherent simplification to incremental special cases. Do not duplicate a provider's internal engine, invent abstractions, add speculative features, or create security mechanisms without a concrete affected risk. Remove superseded code.
- Make routine implementation decisions independently. Use available local tools, fixtures, disposable databases, browser checks, safe test environments and GitHub PR tools without asking for approval at each step. Use authorized test data and credentials only; never expose secrets. Use read-only provider diagnostics only within an existing Owner-approved scope.
- One accountable agent by default; use orchestration when independent specialist work materially reduces delivery time. The [optional factory](.factory/workflow.md) supports coordinated work. No required issue, specification, model, extra reviewer or repeated review cycle.
- Verify the actual requested flow and affected dependencies. A green unit suite is not a substitute for functional acceptance. For financial/auth/security changes, exercise the affected trust boundary and meaningful failure paths; use realistic provider evidence and a disposable database where persistence matters. Do not rerun unrelated checks locally or duplicate CI. Missing verification evidence must not stop unrelated implementation. If a required check fails, fix it within scope; use a coherent draft checkpoint only for a genuine unresolved blocker and report it precisely, not as a substitute for available work.
- Prefer a short plan and a short PR: outcome, relevant tests, limitations, exact head. Commit and push coherent progress on the assigned feature branch. Mark ordinary PRs ready once the acceptance checks pass; no additional permission needed to open/update/mark ready or request review. Never mark unfinished work ready. Do not force-push or discard another agent's work.
- If work addresses an existing issue, reference it in the PR (`Closes #N` only for complete scope; `Refs #N` for partial work). After the PR is merged into the intended integration branch and its acceptance criteria are met, verify the issue state and close completed issues directly with a link to the merged PR. Do not wait for a later merge to `main` or ask for another approval. Leave partial work and pending live acceptance open.
- If a design repeatedly fails, reconsider the simplest supported solution rather than accumulating adapters, flags or special cases. Continue independent safe work; ask the Owner only for a material product, financial, security, governance or release decision that exceeds the approved task.

## Branch and authority boundaries

- Follow the requested existing integration branch; otherwise use `development`. Use dedicated feature branches and PRs. Keep `dev3`, `gecko`, and `gecko-mainnet` isolated; never synchronize or cross-merge them on your own.
- Normal internal non-draft PRs to `development` and eligible `dev3` can use existing CI auto-merge. For ordinary code PRs into `gecko`, agents may merge the exact passing head when the repository permits it, after checking the current base/head and required checks. Never bypass failed checks. No direct pushes to integration branches.
- `gecko-mainnet` is the Owner's private Mainnet testing environment, not staging or production. Ordinary code PRs may be merged by agents after exact-head CI and functional acceptance, as for `gecko`. Vercel deploys the integration branch automatically; no per-commit deployment approval or SHA pin. The initial change from D4-A to persistent testing is an explicitly Owner-approved financial-policy change and requires manual merge and private-access verification before activation.
- Persistent `gecko-mainnet` testing permits repeated supported user-authorized buys/sells with any currently selected, server-verified Privy-associated Solana wallet of a tester logged into the isolated app. No fixed DID, wallet, trade amount, campaign/daily notional cap, acquisition requirement, order-count quota or activation window. Keep available funds, order/quote freshness, exact consent, verified costs and minimum output, account/session isolation, idempotency and finalized reconciliation. No agent may sign or move funds for a tester. Keep environment access private and retain manual disable/recovery.
- `staging` and `main`: manual Owner merge, promotion and release. Agents may prepare PRs and evidence but must not merge, push directly, deploy or activate financial capabilities independently.
- Governance (including this file, `.factory/`, Brain policy, workflow and security rules), CI controls, financial policies, migrations affecting real data, secrets, public domains and real-money operations require explicit Owner scope/authorization. Governance PRs require Owner manual merge; use draft status if an existing automatic gate would not exclude them.
- Never autonomously sign/submit Mainnet transactions or move money, activate a new financial capability, expose the private test environment or use production credentials. A tested application may submit the exact transaction a tester explicitly signs under the approved persistent testing policy. User wallet approval is separate from login. Never store user signing keys.
- Stop the affected unsafe action for a material authority/safety blocker; do not invent an authorization. Continue unrelated safe work only if still inside the assigned task.

## Current MVP invariants

- English launch UI, USD display, i18n foundation. Privy authentication and user wallets; exact-mint-verified xStocks; TradingView informational charts; Jupiter as the only direct trading integration.
- Development Solana Devnet/offline Jupiter fixtures. Live Jupiter V2 is Mainnet-only: persistent private testing is approved on `gecko-mainnet` after the one-time transition; staging/production remain separately authorized. No speculative multi-provider system, DeBro commission/referral, privileged custody or autonomous production trading.
- Use the current [integration contract](docs/brain/INTEGRATIONS.md): validate user-authorized economic effects and exact packet identity; do not reproduce the liquidity router. Preserve concrete security requirements and the policy of the actual environment; D4-A campaign restrictions are historical, not requirements for the new private testing policy.
- Notion records Owner-approved product decisions. Report material contradictions rather than inventing policy.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
