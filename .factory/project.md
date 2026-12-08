# DeBro Engineering — GitHub Project

GitHub issues are the canonical backlog, with a private GitHub Project as the working view. Do not duplicate tasks in Notion or Brain. The Project is a convenience, not an execution prerequisite or permission grant.

## Configuration

Create or reuse a **private** user-owned Project named DeBro Engineering and link it to debro-app. Board grouped by Status; table sorted by Priority. Status options: Backlog, Ready, In Progress, In Review, Blocked, Done. Priority single select: P0, P1, P2, P3 (urgent to low). Repository labels: `type:feature`, `type:bug`, `type:refactor`, `type:chore`, `type:research`, `type:documentation`; `area:trading`, `area:portfolio`, `area:market-data`, `area:auth`, `area:wallet`, `area:ui-ux`, `area:infrastructure`, `area:agent-factory`; `risk:low`, `risk:medium`, `risk:high`. Apply one type and risk, relevant area(s); do not duplicate Project states with labels. Reuse equivalent existing labels when appropriate; do not delete unrelated labels. Use native issue dependencies when available, otherwise explicit blocking issue links. Never make private data public.

- Backlog: identified, not ready.
- Ready: defined, authorized, dependencies resolved.
- In Progress: active accountable implementation.
- In Review: PR or required acceptance pending; distinguish draft vs ready in PR.
- Blocked: concrete impediment, owner/next action documented.
- Done: verified [completion](definition-of-done.md), not merely a passing PR.

On pickup add the issue to the Project and record lead/branch/PR in an issue comment. Use an assignee only if it represents actual ownership and is available; do not impersonate agents. Update status at meaningful transitions; avoid noisy comments. Never enable auto-close or auto-Done based solely on PR state, especially for non-default branches or pending acceptance.

## Setup and fallback

In GitHub, open the account's Projects page, create/reuse the private board, configure the Status/Priority fields, link the repository from its Projects tab, and add #180. In repository Issues > Labels, create missing classifications. Verify actual Project/label updates from the agent environment before relying on automation; do not create broad tokens or alter access settings without Owner authorization.

If the current agent has issue access but no Project/label capability, use a concise comment `Status: In Progress | Lead: ... | Branch: ... | PR: ...` (with actual values) and record subsequent transitions in comments; use issue open/closed state and linked PR as durable evidence. If Project access later becomes available, reconcile from actual issue/PR state. Do not claim setup or status changes that did not occur. If even issue access is unavailable, preserve a checkpoint and report the limitation.

GitHub issue forms are loaded from the default branch. Phase 1 prepares them on gecko-mainnet; until a separately Owner-approved promotion to main, use the [task brief](templates/task.md) or copy the form content into the issue body. Do not change the default branch or main just to activate forms.
