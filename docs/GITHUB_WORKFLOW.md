# GitHub workflow — autonomous development, Owner-controlled release

## Routine work

1. Use the [Task-to-PR workflow](../.factory/workflows/task-to-pr.md). A GitHub issue defines scope, dependencies and acceptance. Post-hackathon web work starts from the latest `development` with a dedicated feature branch and one PR per issue. Continue the assigned branch or PR. Read-only requests and trivial isolated fixes may omit a new issue.
2. Implement the smallest complete outcome and run relevant local checks. Use available provider tools and optional delegation without making either a prerequisite. The lead integrates changes and fixes concrete failures. Use existing CI for full automated verification.
3. Commit and push coherent progress. Open/update one PR per coherent issue (linked exceptions allowed), use draft for unfinished work or governance, and mark routine PRs ready when pre-merge acceptance passes. Include the linked issue, actual checks, limitations, risk and exact head. Material high-risk changes require independent exact-head review; unavailable review blocks integration, not independent implementation. No permission needed for routine PR actions.
4. For an eligible ordinary PR, verify functional acceptance, required review, passing CI for the exact head and a current, conflict-free base before marking ready. Reverify after a head change. Use the existing CI integration path without another Owner approval. The workflow handles the default pull request activity types (`opened`, `synchronize`, `reopened`). A ready transition alone does not trigger it, and re-running a draft event retains the draft payload. For a PR validated in draft, mark it ready and reopen the same PR against the verified base to run CI with an eligible event. Check the live PR and workflow outcome.

5. Close existing issues as part of delivery: use `Closes #N` for complete scope and `Refs #N` for partial work. GitHub closing keywords automatically close issues only on merges to the default branch. After a verified merge into the intended integration branch, the delivering agent checks the issue and closes it as completed with a resolution link when all acceptance criteria are met. Never close on an unmerged PR, incomplete scope, or pending required live acceptance. If the merge happens after the agent's session ends, perform this check at the next task. Follow the [Definition of Done](../.factory/definition-of-done.md) and update [Project status or fallback](../.factory/project.md). Do not create a duplicate issue or a new CI job just to close an issue.

| Target | Routine integration |
| --- | --- |
| `development` | Existing CI auto-merges eligible internal non-draft PRs (non-dev3 heads). |
| `dev3` | Outside this migration. Existing CI still has its own internal `dev3/*` integration path. |
| `gecko` | Existing read-only research environment, outside this migration. |
| `gecko-mainnet` | Frozen hackathon branch. Preserve the submission, existing Privy-authenticated Mainnet test deployment and manual recovery capability. All migration PRs target `development`. |
| `staging`, `main` | Manual Owner integration, promotion and deployment. Agents may prepare PRs and evidence only. |

No direct pushes to integration branches, force pushes, cross-environment merges or unapproved synchronization. The Owner controls branch settings and releases. Code merge never grants permission to use real money.

## Manual gates

Governance, security or authentication changes, CI controls, material financial behavior, live provider activation, trading quota policy, live-data migrations, secrets, access protection, deployment configuration and releases require explicit Owner authority. Governance and other Owner-gated PRs require manual Owner merge. Governance includes `AGENTS.md`, `.factory/`, Brain policy, `docs/GITHUB_WORKFLOW.md`, `.github/workflows/`, and security rules/checks. Keep governance PRs draft for Owner review. Independent review and exact-head CI still apply. The workflow's sensitive-file filter covers `.github/workflows/`, `AGENTS.md`, `docs/GITHUB_WORKFLOW.md`, `docs/security/`, `scripts/security/` and `tests/security/`. Apply the full policy, including for changes outside that filter.

The [Mainnet testing runbook](security/GECKO_MAINNET_RUNBOOK.md) governs the existing `gecko-mainnet` deployment. Persistent user-initiated buy/sell remains approved for Privy-authenticated users with a verified selected wallet under the existing Privy-only access boundary. The Owner retains manual disable and recovery. Agents do not independently activate new financial capabilities, use production secrets, sign/submit Mainnet transactions, mutate real financial data, change access protection, set public domains, or deploy protected release environments. Safe local tests and disposable databases do not require separate approval.

## Checks

CI validates documentation, lint, typecheck, tests, build, authentication HTTP checks and dependency audit. Run only useful affected checks locally; required CI stays in force. Do not claim an unexecuted test or an earlier SHA's check passed for new changes.

The [Privy Zod exception](security/PRIVY_DEVELOPMENT_EXCEPTION.md) is limited to its approved contexts, findings and expiry. Staging/main/dev3 retain strict high/critical auditing. On 2026-12-16 the GitHub API reported repository-native auto-merge disabled, no classic protection or applicable rules on `development`, and `gecko-mainnet` as the GitHub default branch. The GitHub Actions merge job waits for documentation and quality CI and matches the PR head SHA when squashing. Check the latest base before triggering eligible CI and verify the integrated result. The merge job checks the base branch name only. The repository's manual gates and exact-head verification apply regardless of GitHub settings.

## Deployment boundaries

The committed [Vercel allowlist](../vercel.json) permits Git deployments for `development`, `gecko`, `gecko-mainnet`, `staging` and `main`. It disables other branches by default. This is deployment eligibility. Release, credential and access authority comes from the environment policy.

On 2026-12-16, a read-only review of the Vercel `debro-app` project found:

- Separate Preview deployments for [`development` at `ce510993`](https://vercel.com/franrappazzini98outlookcoms-projects/debro-app/DQMccqnayb63GoJamSfPLEtEQ51W) and [`gecko-mainnet` at `9c00edec`](https://vercel.com/franrappazzini98outlookcoms-projects/debro-app/ASCKHW77pWT8PxwRW4FiV4hzZE44). The [`main` deployment at `ef5a6b37`](https://vercel.com/franrappazzini98outlookcoms-projects/debro-app/58zJGF6VEGx9P7yPfBdjmknCatnw) has the Production target. No `staging` deployment or custom Vercel environment was returned. Vercel retains older `dev3` deployment metadata despite the current development allowlist.
- Preview Privy app/client/secret variable entries are scoped to `development`. Shared Preview Devnet RPC/WS entries are present. No `development` assignment was returned for Mainnet canary switches or credentials, `COINGECKO_API_KEY`, `JUPITER_API_KEY` or `XSTOCKS_ENVIRONMENT`. The Devnet catalog defaults to the xStocks Stage API. Use fixtures for migration acceptance.
- Mainnet canary Privy, RPC, database, provider credentials and trading switch entries are scoped to `gecko-mainnet`. Generic Neon/PostgreSQL entries including `DATABASE_URL` and `DATABASE_URL_UNPOOLED` are unscoped across Preview and Production. Scoping metadata alone cannot establish which database instances the values point to or whether any credentials coincide. Project settings report Vercel SSO protection disabled. The approved Mainnet testing boundary is application-level Privy authentication.

Remaining Owner environment decisions:

1. Confirm the Development Preview's Privy app, allowed origins and Devnet RPC are isolated as intended. Before any database-backed Preview acceptance, confirm or isolate the effective Development Preview database and its grants from financial data and release environments. Use disposable PostgreSQL for development verification.
2. Decide whether the Development Preview needs an authorized indicative data credential after verifying provider terms, price basis, organization limits and quota isolation. Any market-provider activation is a separate Owner decision.
3. Keep the frozen deployment under its existing recovery runbook. Any change to its credentials, access protection or branch policy, and any staging or production activation, remains Owner-controlled.

The review covered deployment metadata and environment variable names and scopes. Existing application login, wallet authorization and live financial behavior require their own acceptance evidence.
