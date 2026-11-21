# DeBro Brain — operational index

This directory is the **minimal current context** for Orca, not a history of every prior discussion.

| File | Use |
| --- | --- |
| [PROJECT_CONTEXT.md](PROJECT_CONTEXT.md) | What DeBro is and what the MVP does |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Technology, environment separation and development constraints |
| [PRODUCT_DESIGN.md](PRODUCT_DESIGN.md) | UX/UI, visual identity, accessibility, i18n |
| [INTEGRATIONS.md](INTEGRATIONS.md) | Approved providers and their boundaries |
| [ROADMAP.md](ROADMAP.md) | Approved implementation order |
| [OPEN_DECISIONS.md](OPEN_DECISIONS.md) | Facts that must not be invented |

Also read [AGENTS.md](../../AGENTS.md), [GitHub workflow](../GITHUB_WORKFLOW.md) and [security rules](../security/SECURITY_RULES.md).

Before implementing a task, Orca creates or finds a GitHub Issue, works from a dedicated branch, links the PR, and verifies CI and the merge into `development` before closing the Issue.

Notion holds the approved human-facing architecture and decision record; this Brain is a concise curated execution snapshot. A contradiction should be raised, not settled by a guess. No old provider debate or obsolete changelog is an active instruction.
