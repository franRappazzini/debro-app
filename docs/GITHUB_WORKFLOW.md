# GitHub workflow — simple, owner-controlled

## Branches
- `development`: Orca's normal integration target. Small non-`dev3` feature PRs may auto-merge **only after CI succeeds** and the workflow's sensitive-file gate allows the change.
- `dev3` (**planned; not created by this PR**): independent hackathon integration branch, created later by the Human Owner from `development` when a code baseline exists. Separate worktree. Only `dev3/*` feature PRs targeting `dev3` may auto-merge after the same CI and sensitive-file gate. No automatic merging or synchronization in either direction between `dev3` and `development`.
- `staging`: Human Owner manually promotes a validated release candidate. The app environment runs on Solana **Mainnet** but any real transaction remains separately disabled until an explicitly authorized canary.
- `gecko-mainnet`: Isolated Owner-only Preview branch. GitHub CI runs offline validation on PRs and pushes. The Human Owner merges manually.
- `main`: Human Owner manually approves and performs production release. Agents **must not push, merge or open an automated release** into this branch.
- The owner handles branch settings, domains and production deployment. No server-enforced branch rules are assumed on this private repository.

## Default development workflow

One agent, one scoped task: implement the Owner's explicit request, run relevant tests for the change and affected dependencies, report results and return the PR. Do not require full local application testing, multi-agent orchestration, fixed models or repeated independent review cycles for ordinary changes. Financial, authentication, security and migration work must still verify the affected safety-critical paths. The [optional Software Factory](../.factory/workflow.md) is used only at the Owner's explicit request. Existing automated CI, security checks and manual authorization rules are unchanged. Governance files (including `.factory/`) are Owner-controlled and must not be edited by an implementation agent unless explicitly assigned.

## One task, one PR
1. Read the relevant Brain pages; create a small Issue with acceptance criteria and non-goals.
2. Build on a dedicated branch; add tests appropriate to the change. Do not directly push to `development`, future `dev3`, `staging`, or `main`.
3. Normal DeBro features target `development`; hackathon features use `dev3/*` and target only `dev3` (after the Owner creates it). Provide evidence and screenshots for material UI changes.
4. CI validates foundational documentation; once the app exists, npm lint, typecheck, tests, build and high-severity dependency audit.
5. If CI passes and the PR is internal, non-draft and does **not** touch governance-sensitive files, it may squash-merge the exact validated head commit: non-`dev3` heads into `development`, or `dev3/*` heads into `dev3`. Both jobs recheck the live PR base and head. Never auto-merge a `dev3`-named head into `development`.
6. Governance-sensitive PRs (including `.github/workflows/**`, `AGENTS.md`, `docs/GITHUB_WORKFLOW.md`, `docs/security/**`, `scripts/security/**` and `tests/security/**`) require **manual merge**, even to development.
7. The owner explicitly manages release to staging/main. A passing CI run never grants production deployment or permission to trade. The future hackathon worktree will use its own Devnet-only deploy, env, RPC, secrets and wallets; this CI PR configures none of them.

## Important limitation
Without enforced GitHub branch protections, CI cannot technically stop a human/manual merge or direct push (including a mistaken `dev3` → `development` merge). These are **agent operating prohibitions**, not a claim of server-side enforcement. Automatic merges are gated by this workflow only. The initial docs/CI PR must be reviewed and merged manually because it introduces governance-sensitive files.

## CI evolution
Bootstrap has no `package.json`: the quality job reports that code checks are not yet applicable, while documentation checks run. When `package.json` is introduced, its `package-lock.json` and scripts are required. Add a PostgreSQL service/test job only in the later PR that introduces migrations and database tests; do not invent failing `db:migrate` scripts ahead of time.

## Temporary development dependency exception

The [Privy Zod exception](security/PRIVY_DEVELOPMENT_EXCEPTION.md) evaluates the complete npm audit report. Only the exact approved high findings may pass normal development checks and offline `gecko-mainnet` PR and push checks before expiry. Staging, main and dev3 retain strict high/critical auditing. The protected Owner-only `gecko-mainnet` Preview uses the separate canary context and attestation in the deployment runbook. Audit errors and unrelated high/critical findings fail. Changes to the policy, checker and its tests require Human Owner review and manual merge.
