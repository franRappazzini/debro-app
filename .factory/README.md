# DeBro Agentic Software Factory

GitHub issues are executable work contracts; PRs and actual evidence establish delivery. The lead agent owns the result end to end, not just code generation. Orca is an execution environment, not a required runtime or model. Read [AGENTS.md](../AGENTS.md) and the relevant [Brain](../docs/brain/README.md) topics.

| Request | Workflow |
| --- | --- |
| Prepare or refine issue #N | [Spec](workflows/spec.md) |
| Implement issue #N / Resume issue #N | [Task-to-PR](workflows/task-to-pr.md) |
| Review PR #N | [Review](workflows/review.md) |
| Improve the factory | [Improve](workflows/improve.md) |

Use the issue's approved scope, target and acceptance. Post-hackathon web migration issues target `development`. The [GitHub workflow](../docs/GITHUB_WORKFLOW.md) defines the ordinary integration lifecycle and manual Owner gates. A direct non-trivial implementation request without an issue should create/link one before implementation; read-only requests and trivial isolated fixes may proceed without a new issue. Never invent material product or financial authority. If issue access is unavailable, record a concise temporary task contract and blocker; do not claim a linked issue was created. Restore traceability when access returns. No parallel backlog in Notion or Brain.

**Definition of Ready:** one coherent outcome; current context; observable acceptance and verification; material constraints/out-of-scope; target branch; risk; no unresolved blocking dependencies or material Owner decisions. Avoid speculative future architecture or mandatory implementation detail. Small tasks can be brief.

See [Definition of Done](definition-of-done.md), [Project and status](project.md), [GitHub workflow](../docs/GITHUB_WORKFLOW.md) and [security baseline](../docs/security/SECURITY_RULES.md). Optional [roles](agents/) and [templates](templates/) are assignment aids, not separate gates. Use independent specialists when valuable; never pin a specific model, IDE, quota, launch syntax or fixed number of workers. No governance or authority changes without explicit Owner scope and manual merge.
