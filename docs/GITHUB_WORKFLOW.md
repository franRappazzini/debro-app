# GitHub workflow — autonomous development, Owner-controlled release

## Routine work

1. Use the [Task-to-PR workflow](../.factory/workflows/task-to-pr.md). A GitHub issue is the default contract for implementation; only read-only requests and trivial isolated fixes may omit a new issue. Use the issue's target integration branch and an isolated feature branch/worktree where available; continue the assigned branch/PR. Separate specification files and specialist delegation are optional.
2. Implement the smallest complete outcome and run relevant local checks. Use available provider tools and optional delegation without making either a prerequisite. The lead integrates changes and fixes concrete failures. Use existing CI for full automated verification.
3. Commit and push coherent progress. Open/update one PR per coherent issue (linked exceptions allowed), use draft for unfinished work or governance, and mark routine PRs ready when pre-merge acceptance passes. Include the linked issue, actual checks, limitations, risk and exact head. Material high-risk changes require independent exact-head review; unavailable review blocks integration, not independent implementation. No permission needed for routine PR actions.
4. For an eligible ordinary PR, use the existing merge path. Check the live base/head, current passing required checks and conflicts before any agent-initiated merge. Never bypass a failed check or merge unverified/unfinished work.

5. Close existing issues as part of delivery: use `Closes #N` for complete scope and `Refs #N` for partial work. GitHub closing keywords automatically close issues only on merges to the default branch. After a verified merge into the intended integration branch, the delivering agent checks the issue and closes it as completed with a resolution link when all acceptance criteria are met. Never close on an unmerged PR, incomplete scope, or pending required live acceptance. If the merge happens after the agent's session ends, perform this check at the next task. Follow the [Definition of Done](../.factory/definition-of-done.md) and update [Project status or fallback](../.factory/project.md). Do not create a duplicate issue or a new CI job just to close an issue.

| Target | Routine integration |
| --- | --- |
| `development` | Existing CI auto-merges eligible internal non-draft PRs (non-dev3 heads). |
| `dev3` | Existing CI auto-merges eligible internal non-draft `dev3/*` PRs. Keep hackathon isolated. |
| `gecko` | Ordinary code PRs may be merged by the agent after passing CI for the exact head, if repository permissions allow. |
| `gecko-mainnet` | Ordinary code PRs may be merged by the agent after passing CI for the exact head and functional acceptance. Vercel automatically deploys the integrated branch to the Privy-authenticated Mainnet test Preview, without a per-SHA pin. |
| `staging`, `main` | Manual Owner integration, promotion and deployment. Agents may prepare PRs and evidence only. |

No direct pushes to integration branches, force pushes, cross-environment merges or unapproved synchronization. The Owner controls branch settings and releases. Code merge never grants permission to use real money.

## Manual gates

Governance, security policy, CI controls and material financial policy changes require explicit Owner scope and manual merge. This includes `AGENTS.md`, `.factory/`, Brain policy, `docs/GITHUB_WORKFLOW.md`, `.github/workflows/`, and security rules/checks. Keep governance PRs draft where the current auto-merge workflow does not recognize every such path; do not use an agent merge to bypass this rule. The existing CI YAML is unchanged and its automated sensitive-file filter is not a comprehensive policy enforcement mechanism.

The [Mainnet testing runbook](security/GECKO_MAINNET_RUNBOOK.md) governs `gecko-mainnet`. Persistent user-initiated buy/sell by all authenticated Privy users is approved under the implemented policy and Owner-authorized Privy-only access boundary (no Vercel login or additional allowlist); routine automatic branch deployments and subsequent supported user trades do not require another approval. Agents do not independently activate new financial capabilities, use production secrets, sign/submit Mainnet transactions, mutate real financial data, change access protection, set public domains, or deploy protected release environments. Safe local tests and disposable databases do not require separate approval.

## Checks

CI validates documentation, lint, typecheck, tests, build, authentication HTTP checks and dependency audit. Run only useful affected checks locally; required CI stays in force. Do not claim an unexecuted test or an earlier SHA's check passed for new changes.

The [Privy Zod exception](security/PRIVY_DEVELOPMENT_EXCEPTION.md) is limited to its approved contexts, findings and expiry. Staging/main/dev3 retain strict high/critical auditing. Governance changes remain manual. Repository instructions are operating rules, not a claim of server-enforced branch protections.
