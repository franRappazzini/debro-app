# DeBro — Agent Operating Contract

Build a functional, fast, secure and maintainable broker. Deliver the requested product outcome, not a framework or a copy of the provider's internals. DeBro is a small modular monolith; do not reuse archived debro-web code.

## Start here

For implementation, use a GitHub issue as the canonical task contract. `Implement issue #N` invokes [Task-to-PR](.factory/workflows/task-to-pr.md); `Resume issue #N` resumes the same task; `Review PR #N` invokes [Review](.factory/workflows/review.md). Read [Factory](.factory/README.md) for Spec, Improve, readiness and completion. A direct request authorizes only its stated scope; create/link an issue for non-trivial implementation when none exists. Read-only questions and trivial, isolated fixes need no new issue. No task may override security or Owner authority.

## Work autonomously

- Read this file, the [security baseline](docs/security/SECURITY_RULES.md), [GitHub workflow](docs/GITHUB_WORKFLOW.md), and only the relevant [Brain](docs/brain/README.md) topic. Inspect the current branch and code before making assumptions. Historical evidence is reference, not an active task list.
- Choose the smallest coherent solution. Use configured provider MCP tools, official documentation and SDKs when relevant; verify actual contracts and capabilities. If a tool is unavailable, use an authorized alternative or continue directly. A tool, IDE, model or agent is never a project dependency or a prerequisite to routine work.
- Make routine technical decisions and use authorized local tools, fixtures, disposable databases, GitHub and safe test environments independently. Prefer a short plan only for complex work. Remove superseded code and unnecessary checks; preserve concrete safety and product invariants. Do not invent abstractions, policy engines or speculative features.
- One accountable agent by default. Follow the relevant [factory workflow](.factory/README.md); delegate specialist work only when it materially improves delivery or the Owner requests it. Material high-risk changes require independent review of the exact final head before integration; a competent independent reviewer may use any available authorized runtime. Discover only the orchestration capabilities of the current environment. No prescribed launch commands, models, role hierarchy or extra approval. If delegation fails or runs out of capacity, the lead continues directly or reassigns within available resources.
- Own the requested outcome through implementation, integration, verification and PR delivery. Do not stop at an audit, plan, passing helper tests or an intermediate checkpoint. Resolve concrete failures and continue independent work if another item is blocked. A real external, authority or execution-capacity blocker may justify a draft checkpoint; report the precise remaining work and recovery path, not a completion claim.
- Verify the affected user flow and meaningful failure cases. Use provider-derived evidence when obtainable and disposable PostgreSQL for persistence changes. Do not duplicate full CI locally without a reason, or repeatedly audit unchanged code. Distinguish implementation, automated verification and live acceptance. Never fabricate measurements or tests.
- Escalate only material product, financial, security, governance or release decisions outside the authorized scope, or an external prerequisite you cannot safely resolve. Do not ask for routine approvals, fixed test identities, new credentials or configuration merely to work around an implementation defect.

## Delivery and authority

Follow [GitHub workflow](docs/GITHUB_WORKFLOW.md) for branches, CI, PRs and issue closure. Use `development` for post-hackathon web work, with a dedicated branch and one PR per issue. Continue the existing PR when assigned. React Native work is on hold. Preserve the `gecko-mainnet` submission and leave `gecko`, `dev3`, `staging` and `main` outside this migration. No direct pushes to integration branches, force pushes, unauthorized cross-branch synchronization or discarded worker changes.

Commit and push coherent progress. For eligible ordinary PRs, complete functional acceptance and required review, verify CI for the exact head, mark ready and use the existing integration workflow without another Owner approval. Verify the merge to `development` before closing the issue and updating the Project. Follow the [Definition of Done](.factory/definition-of-done.md); a missing Project integration is not permission to invent status or close incomplete issues. Governance (including these rules, .factory, Brain policy, GitHub workflow and security rules), CI controls, material financial policy, live provider activation, trading quota policy, live-data migrations, secrets, access protection and releases retain explicit Owner authority. Governance PRs require manual Owner merge. Staging and main are always manual releases.

## Product and financial boundaries

- English launch UI, USD display, existing design system and i18n. Privy is the exclusive identity/wallet integration; use the verified asset registry and exact on-chain mints. CoinGecko remains the current indicative market data integration where configured. TradingView supplies separately labelled charts and SEC EDGAR supplies issuer fundamentals. The [market-data migration](docs/jupiter-market-data-migration.md) evaluates Jupiter Price V3 and Tokens V2 for future indicative data. Activation requires an Owner decision. Keep the existing Jupiter Swap V2 order, execute and build behavior. No DeBro commission/referral, privileged custody, new execution provider or unapproved financial feature.
- Development targets an isolated Solana Mainnet application in Vercel Preview. Use the current Devnet path and offline fixtures during preparation. Follow the [Development Mainnet contract](docs/development-mainnet.md) for the separate Owner activation gates and the [financial policy review](docs/security/DEVELOPMENT_MAINNET_POLICY.md) for the pending trading decisions. The frozen `gecko-mainnet` branch retains its already authorized Privy-authenticated Mainnet test deployment and [manual disable and recovery runbook](docs/security/GECKO_MAINNET_RUNBOOK.md).
- In gecko-mainnet, any authenticated user with a currently selected, server-verified associated Solana wallet may initiate supported trades inside the approved Privy-authenticated deployment, without Vercel login or a separate tester allowlist. No fixed tester identity, wallet, prior acquisition, campaign time/amount/count limits or extra testing approval. Preserve verified funds, exact consent, packet integrity, enforceable economic bounds, current state/expiry, user isolation, reservations, single dispatch and finalized reconciliation.
- Never autonomously sign, submit or move Mainnet funds, activate new financial capabilities, change the approved access boundary, use production credentials, or store user signing keys. Application submission of the exact user-signed authorized packet is permitted under the existing testing policy. Preserve historical approvals and unresolved holds.
- Use current [integration contracts](docs/brain/INTEGRATIONS.md). Prefer documented provider capabilities, not observed wallet addresses or historical profiles. Stop an affected unsafe action, not the whole task. Notion records Owner-approved decisions; resolve material contradictions with the Owner rather than inventing authority.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
