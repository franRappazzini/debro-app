# GitHub workflow — simple, owner-controlled

## Branches
- `development`: Orca's integration target. Small feature PRs may auto-merge **only after CI succeeds** and the workflow's sensitive-file gate allows the change.
- `staging`: Human Owner manually promotes a validated release candidate. The app environment runs on Solana **Mainnet** but any real transaction remains separately disabled until an explicitly authorized canary.
- `main`: Human Owner manually approves and performs production release. Agents **must not push, merge or open an automated release** into this branch.
- The owner handles branch settings, domains and production deployment. No server-enforced branch rules are assumed on this private repository.

## One task, one PR
1. Read the relevant Brain pages; create a small Issue with acceptance criteria and non-goals.
2. Build on a dedicated branch; add tests appropriate to the change. Do not directly modify the three long-lived branches.
3. Target `development`. Provide commands/results and screenshots for material UI changes.
4. CI validates foundational documentation; once the app exists, npm lint, typecheck, tests, build and high-severity dependency audit.
5. If CI passes and the PR is internal, non-draft, targets development and does **not** touch governance-sensitive files, the workflow may squash-merge the exact reviewed head commit.
6. Governance-sensitive PRs (including `.github/workflows/**`, `AGENTS.md`, `docs/GITHUB_WORKFLOW.md` and `docs/security/**`) require **manual merge**, even to development.
7. The owner explicitly manages release to staging/main. A passing CI run never grants production deployment or permission to trade.

## Important limitation
Without enforced GitHub branch protections, CI cannot technically stop a human/manual merge or direct push. These are **agent operating prohibitions**, not a claim of server-side enforcement. Automatic merges are gated by this workflow only. The initial docs/CI PR must be reviewed and merged manually because it introduces governance-sensitive files.

## CI evolution
Bootstrap has no `package.json`: the quality job reports that code checks are not yet applicable, while documentation checks run. When `package.json` is introduced, its `package-lock.json` and scripts are required. Add a PostgreSQL service/test job only in the later PR that introduces migrations and database tests; do not invent failing `db:migrate` scripts ahead of time.
