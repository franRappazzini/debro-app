# DeBro Software Factory — optional

The default is direct work by one agent under [AGENTS.md](../AGENTS.md). The Owner chooses the agent; no mandatory model, issue, spec, orchestration, review role or approval ceremony.

1. **Understand:** define the requested functional result, target branch and material constraints. Reuse the simplest existing solution; no future-proofing or provider reimplementation.
2. **Implement:** own the complete requested slice. Make routine decisions and use approved tools independently. If complexity grows without progress, simplify within the authorized scope.
3. **Verify:** demonstrate the affected flow and relevant failure cases, using safe fixtures or disposable databases. Use realistic provider structures for integration tests. Run focused local checks; CI remains required. Use bounded specialist assignments when independent work materially reduces delivery time, with one accountable lead integrating the result.
4. **Deliver:** complete available implementation even when some verification evidence is missing. Commit/push coherent work, open/update the PR, mark ready when acceptance passes, and use eligible merge paths in AGENTS.md. Use an incomplete draft checkpoint for a genuine unresolved blocker, with exact remaining work. Report actual checks, limitations and SHA; do not conflate a green test suite with a working feature.

No new approvals for routine code/test/PR actions or eligible automatic `gecko-mainnet` Preview deployments. Private testers authorize their own transactions; agents do not trade. Governance changes, new financial capabilities, production/staging releases and changes to private-access protection retain Owner control. Preserve Owner-controlled gates, security baseline and existing CI. Local browser/Privy checks use localhost:3000.
