# DeBro Software Factory

## Preflight

Read `AGENTS.md`, the relevant Brain topics, the security rules and the
GitHub workflow. Record the issue, draft PR and approved base, task scope,
acceptance criteria, risks, exclusions and verification plan in the
[task brief](templates/task.md).

Verify installed agent IDs with `orca agent installed --json`, the pinned
OpenCode ID with `opencode models`, and the pinned Codex IDs and supported
efforts in the active Codex runtime (`model/list` or the model picker).
Confirm launch syntax with `orca orchestration worker-start --help`. Use
[models.json](models.json) for exact assignments and record the requested
and effective model and effort from preflight and launch. For OpenCode,
omit `--effort`. Orca may report effective effort `high`, which the
Human Owner has approved. Report missing capabilities and stop affected
work until the Owner resolves them.

## Assignment and design

The orchestrator names one accountable Primary Builder for delivery and
integration. Select the Builder by risk.

- Low-risk documentation and isolated visual changes use Savant.
- Normal application development uses Terra high.
- Financial, authentication, security and complex architectural changes
  use Sol high as Critical Builder. That Builder owns the affected lifecycle
  end to end.

Delegate isolated components, fixtures, tests or documentation to Savant
Support Builders with explicit editable scope and a verification handoff.
The Primary Builder owns integration and the candidate result.

For high-risk work, require independent technical design review before
implementation and independent Sol high Security review for affected trust
boundaries before integration. Escalate material ambiguity and actions
requiring separate authorization to the Human Owner.

## Build, review and correct

1. Reproduce substantive defects with failing regression tests before
   correcting them. Record the baseline SHA and red and green commands.
2. Verify critical subsystems with targeted checks before dispatching full
   independent reviews. Hand reviewers the frozen full SHA, brief and
   evidence. Include Code and QA, UX and UI where applicable, and Security
   for high-risk work. Reviewers work independently and read-only.
3. Rerun targeted checks and independent reviews for each correction.
   Use the approved correction budget. If two rounds leave the same
   structural problem unresolved, stop incremental patching and reassess
   the design or escalate the Builder model explicitly. Take any change in
   approach back through its design and Owner gates.
4. Require separate final approval and applicable CI against the same final
   full SHA after the last edit. Record each review decision, CI outcome,
   residual limitations and blockers. Final approval applies only to its
   reviewed SHA.

## Safety and authorization

Keep the task branch and draft PR within the repository branch rules.
Preserve all independent review, CI and Human Owner authorization gates.
Use deterministic offline fixtures for financial tests and disposable
databases for migration rehearsal. Use `http://localhost:3000` for local
Privy and browser verification. Keep credentials and user data out of
workers, fixtures and evidence. Follow repository gates for merge,
deployment, live data, funding, signing and Mainnet execution.
