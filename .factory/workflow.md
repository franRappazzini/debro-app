# DeBro agentic software factory

This directory defines a repeatable operating workflow for DeBro work. The current change establishes the workflow only. It does not implement D4-R.3, change application code, deploy, touch live data, or sign or execute a transaction.

## Start with preflight

Run preflight from the intended DeBro checkout before dispatching work:

```sh
orca agent installed --json
opencode models
orca orchestration worker-start --help
```

Confirm that Orca lists `opencode` and that `opencode models` lists the exact pinned model in [models.json](models.json). Confirm Codex exposes `gpt-6.2-sol` in the active Codex model picker/runtime. Orca’s `worker-start --help` is the source of truth for launch flags. The validated form is:

```sh
orca orchestration worker-start --environment local --spec-file .factory/templates/task.md --worktree current --agent opencode --model subq/subq-savant-1.4
```

For Codex workers, use `--agent codex --model gpt-6.2-sol --effort medium` for orchestration or `--effort high` for security review and final approval. For OpenCode workers, use `--agent opencode --model subq/subq-savant-1.4` and omit `--effort`. Orca can report effective effort `high` for that launch. The Human Owner authorizes this effective value, so it passes the model gate. Record the requested and effective effort separately in the task record and final report. Model IDs and role assignments live in [models.json](models.json). Role instructions are in [agents/](agents/).

Stop before dispatch if the requested agent or exact model ID is unavailable, Orca reports a launch failure, or a needed capability is unclear. Report the exact missing ID/capability and wait for the owner to decide. Never substitute a model, agent, effort, environment, branch or launch mode silently. Do not put credentials, tokens, private keys, user records or other secrets in prompts, files, logs or PRs.

## Risk-based path

The orchestrator records the task goal, acceptance criteria, excluded scope, risk level, target branch, test plan and evidence in a task brief before work begins.

- **Low:** documentation, isolated copy, or non-sensitive visual work. OpenCode spec writer and builder; UX/UI agent when relevant; independent QA.
- **Medium:** application behavior or shared data paths. Add an independent code reviewer and targeted tests.
- **High:** authentication, Privy, wallets, trading, signing, financial data, dependencies, security policy or CI. Add the read-only Sol high security reviewer. Use safe fixtures and the relevant repository security guidance.
- **Critical or uncertain:** stop at planning. The owner defines scope and authorizes any separately controlled action before implementation. Agents never enable Mainnet execution, sign or submit transactions, change production credentials, or deploy.

For tasks using Privy locally, bind the app to `http://localhost:3000`, the owner-authorized Privy development port. Do not switch ports to work around an unavailable callback. For transaction and trading coverage, use deterministic offline fixtures and mocks. Never use a funded wallet, Mainnet RPC submission, live quote-to-execution path, or real user data as a test.

## Work, review and correction loop

1. The spec writer produces a small proposal with acceptance criteria, non-goals, risks and verification evidence. The owner resolves material ambiguity before implementation.
2. The builder works only within the approved scope and reports changed paths, checks and limitations. UI work receives UX/UI review and screenshots when useful.
3. Freeze the candidate commit and record its full immutable SHA. Give that exact SHA and the task brief to independent read-only reviewers. Reviewers inspect the diff and evidence; they do not edit files, run signing/execution flows, approve external actions, or access secrets.
4. The builder may make at most **two correction rounds**. Each correction creates a new SHA and invalidates all previous reviews and CI evidence. Re-freeze and independently review the new SHA. After two rounds, unresolved findings return to the owner.
5. Run the applicable CI and checks against the final frozen SHA, after the last edit. Record the SHA alongside review and CI results. Any subsequent change starts a new review and CI cycle.

OpenCode handles routine spec writing, implementation, UX/UI, code review and QA by default. Codex GPT-6.2 Sol medium coordinates the work; Sol high performs the independent security review and final agent approval. The final agent approval is a review result, not permission to merge, deploy, sign or execute.

## Repository and financial safety

Follow the current repository `AGENTS.md`, security rules, and GitHub workflow. In particular:

- Use a task branch and a draft PR. For this configuration, the target is the owner-only `gecko-mainnet` branch.
- Keep owner-controlled branches and sensitive changes behind the Human Owner’s explicit review and merge gate. CI success does not authorize a merge, deployment, domain change or live transaction.
- Never push or merge directly to `staging` or `main`, and never bypass failed checks.
- No Mainnet signing or transaction submission. No deployment or live-data mutation.
- Keep tests offline and fixture-based. Do not add real secrets, private keys, credentials or sensitive user records to the repository or task artifacts.

## Required task record

Use a template from [templates/](templates/). Every handoff carries the task brief, exact repository/branch, editable scope, risk level, selected role/model, acceptance criteria and verification steps. Every final report states the final SHA, reviews, CI/check results, residual risks and blockers. For this initial configuration PR, application tests and D4-R.3 work are explicitly out of scope.
