# Definition of Done

Before routine merge, establish all pre-merge criteria:

- [ ] Approved issue scope and observable acceptance implemented; relevant exclusions preserved.
- [ ] Affected user flow and meaningful failure cases verified; actual commands/results and skipped checks recorded.
- [ ] Complete diff reviewed; material findings resolved and required independent review covers final head.
- [ ] Required CI passed for the exact current head; target/base, permissions and conflicts checked.
- [ ] PR links issue and evidence; active documentation updated when behavior or policy changes.
- [ ] Existing manual Owner merge/release gates respected.

Before closing the issue as completed:

- [ ] PR(s) merged into the intended authorized integration branch; no remaining in-scope work.
- [ ] All required acceptance completed, including protected Preview/user testing if specified. If acceptance can only occur post-merge, keep the issue open until verified; never bypass a pre-merge gate.
- [ ] Issue checklist and resolution link reflect actual results; mark Done and explicitly close as completed when needed.

GitHub closing keywords only auto-close through the repository's live default branch. Verify and explicitly close completed issues after integration to `development`. Use Refs for partial work or outstanding acceptance; use Closes only when scope and acceptance are complete. Governance PRs remain manual Owner merges; no automatic policy or live-funds authority. A green CI or unmerged PR alone is not Done. Read-only research issues may close with their approved evidence deliverable when no code/PR is required.
