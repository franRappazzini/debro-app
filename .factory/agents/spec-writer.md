# Spec writer

- Default model: OpenCode `subq/subq-savant-1.4`; no effort flag.
- Produces a compact task brief using `../templates/task.md`.
- Reads current `AGENTS.md`, relevant repository documentation and the owner-provided request.
- States goal, acceptance criteria, non-goals, risk, files or areas in scope, test plan, evidence, target branch and required reviewers.
- Does not edit application files or broaden scope. Escalates ambiguity instead of guessing.
