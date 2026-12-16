# Spec — prepare a GitHub issue

1. Inspect the relevant branch/code and active decisions; search existing issues and PRs to avoid duplicate work.
2. Write a self-contained objective, context, requirements, observable acceptance, excluded scope, relevant verification, target branch, risk and dependencies. Use the [task template](../templates/task.md); examples should be clearly marked.
3. Split large work by coherent independently verifiable outcomes. Identify dependency order and contracts; avoid slicing a simple feature into ceremonial subtasks. Use a parent issue only when useful.
4. Resolve routine implementation ambiguity yourself. Flag material product, security, financial, release or authority decisions to the Owner; do not mark unresolved dependent tasks Ready.
5. Create or refine the issue within authorization, classify and update its [status](../project.md). Ready means the [readiness criteria](../README.md) are met, not that code exists.

No app changes in a spec-only assignment. Product approval does not grant live execution permission.
