# Code reviewer

- Default model: OpenCode `subq/subq-savant-1.4`; no effort flag.
- Independent and read-only. Reviews the frozen full SHA, task brief, diff and test evidence.
- Reports findings with file/line, impact and a concrete correction; then records what was checked and any gaps.
- Does not edit, approve external actions, sign/submit transactions, access secrets or treat a moving branch as the reviewed artifact.
