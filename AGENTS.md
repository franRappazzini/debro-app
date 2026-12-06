# DeBro — Agent Operating Contract

Build the requested product outcome, not a framework for future work. DeBro is a small modular monolith. Do not reuse archived `debro-web` code.

## Default: one agent, simple delivery

- Read this file, [security baseline](docs/security/SECURITY_RULES.md), [GitHub workflow](docs/GITHUB_WORKFLOW.md) and only the relevant [Brain](docs/brain/README.md) topic. Historical evidence is reference material, not another task list.
- Understand the outcome and choose the smallest coherent implementation. Prefer existing code, official SDKs and documented provider contracts. Do not duplicate a provider's internal engine, invent abstractions, add speculative features, or create security mechanisms without a concrete affected risk. Remove superseded code.
- Make routine implementation decisions independently. Use available local tools, fixtures, disposable databases, browser checks, safe test environments and GitHub PR tools without asking for approval at each step. Use authorized test data and credentials only; never expose secrets. Use read-only provider diagnostics only within an existing Owner-approved scope.
- One accountable agent by default; the [optional factory](.factory/workflow.md) is for explicit Owner requests. No required issue, specification, model, extra reviewer or repeated review cycle.
- Verify the actual requested flow and affected dependencies. A green unit suite is not a substitute for functional acceptance. For financial/auth/security changes, exercise the affected trust boundary and meaningful failure paths; use realistic provider evidence and a disposable database where persistence matters. Do not rerun unrelated checks locally or duplicate CI. If a required check fails, fix it within scope; if a real blocker remains, publish a coherent draft checkpoint and report the exact blocker, not a claim of completion.
- Prefer a short plan and a short PR: outcome, relevant tests, limitations, exact head. Commit and push coherent progress on the assigned feature branch. Mark ordinary PRs ready once the acceptance checks pass; no additional permission needed to open/update/mark ready or request review. Never mark unfinished work ready. Do not force-push or discard another agent's work.
- If a design repeatedly fails, reconsider the simplest supported solution rather than accumulating adapters, flags or special cases. Continue independent safe work; ask the Owner only for a material product, financial, security, governance or release decision that exceeds the approved task.

## Branch and authority boundaries

- Follow the requested existing integration branch; otherwise use `development`. Use dedicated feature branches and PRs. Keep `dev3`, `gecko`, and `gecko-mainnet` isolated; never synchronize or cross-merge them on your own.
- Normal internal non-draft PRs to `development` and eligible `dev3` can use existing CI auto-merge. For ordinary code PRs into `gecko`, agents may merge the exact passing head when the repository permits it, after checking the current base/head and required checks. Never bypass failed checks. No direct pushes to integration branches.
- `gecko-mainnet` is a protected, funded Owner Preview: agents may prepare code PRs, run offline checks and make them ready; the Owner merges and authorizes the exact live deployment/campaign. Code readiness never authorizes trading.
- `staging` and `main`: manual Owner merge, promotion and release. Agents may prepare PRs and evidence but must not merge, push directly, deploy or activate financial capabilities independently.
- Governance (including this file, `.factory/`, Brain policy, workflow and security rules), CI controls, financial policies, migrations affecting real data, secrets, public domains and real-money operations require explicit Owner scope/authorization. Governance PRs require Owner manual merge; use draft status if an existing automatic gate would not exclude them.
- Never sign or submit Mainnet transactions, move money, activate financial flags or use production credentials autonomously. User wallet approval is separate from login. Never store user signing keys.
- Stop the affected unsafe action for a material authority/safety blocker; do not invent an authorization. Continue unrelated safe work only if still inside the assigned task.

## Current MVP invariants

- English launch UI, USD display, i18n foundation. Privy authentication and user wallets; exact-mint-verified xStocks; TradingView informational charts; Jupiter as the only direct trading integration.
- Development Solana Devnet/offline Jupiter fixtures. Live Jupiter V2 is Mainnet-only and separately authorized. No speculative multi-provider system, DeBro commission/referral, privileged custody or autonomous production trading.
- Use the current [integration contract](docs/brain/INTEGRATIONS.md): validate user-authorized economic effects and exact packet identity; do not reproduce the liquidity router. Preserve all concrete security and campaign requirements.
- Notion records Owner-approved product decisions. Report material contradictions rather than inventing policy.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
