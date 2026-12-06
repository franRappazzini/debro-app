# DeBro Software Factory — optional

Direct single-agent development under [AGENTS.md](../AGENTS.md) is the default. Use this optional workflow only when the Human Owner explicitly requests it. The Owner chooses the agent/model and any additional roles; model availability is not a routine delivery gate.

## Task
- Define the requested outcome, acceptance criteria, target branch and exclusions. Use the [task brief](templates/task.md) if useful.
- Keep one accountable builder. Use additional agents only for an explicitly requested, useful, bounded assignment.
- Read relevant repository instructions; implement only the assigned scope. Do not change governance, product decisions or unrelated architecture.

## Verify and return
1. Run focused tests covering the change and affected dependencies. Add regression coverage for concrete defects. For financial, authentication, security and migration work, verify affected trust boundaries and negative paths with safe offline fixtures or disposable databases.
2. Review only the affected diff and evidence. Additional independent review is optional unless the Owner explicitly requests it. Recheck affected tests after corrections, not unrelated features or every review role.
3. Report changed files, actual commands/results, final SHA, reproducible blockers and limitations. Stop for unresolved material safety or authority issues. Do not invent new work to extend the task.

Existing automated CI, security requirements, branch rules and Owner authorization for merge, deployment, live data and Mainnet remain unchanged. Local Privy/browser verification uses http://localhost:3000. Never use real funds, credentials or live user data in development tests. The optional factory does not grant operational authority.
