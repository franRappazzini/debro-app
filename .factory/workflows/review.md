# Review — risk-based verification

Inspect the issue, full diff against the intended base and the exact immutable PR head. Verify requirements, scope, relevant trust boundaries, functional acceptance and actual tests. Report severity, file/line, concrete impact, evidence and smallest useful correction. Do not make edits in a read-only review or invent future requirements.

- **Low:** isolated copy, visual or documentation changes without policy effects; self-review is sufficient.
- **Medium:** shared state, caching, API behavior, cross-module changes; integrated regression coverage; independent review recommended when it materially improves confidence.
- **High:** material auth, authorization, wallet/funds, trading, financial persistence, secrets, environment/release controls, CI or governance changes. Independent review of the final head is required before integration, plus relevant integrated and adverse cases. A read-only independent reviewer may be another competent agent or an Owner-authorized human reviewer. No fixed model or runtime; self-review is not independent. When independent review is unavailable, leave a reviewable checkpoint and do not merge.

Risk is based on actual changed behavior, not file extensions; raise risk when new impact is discovered and report it. Do not downgrade solely to avoid review. Independent reviewers must not have authored the changes under review. Lead fixes material findings, rechecks the changed head and obtains a renewed independent review for material high-risk changes; avoid unrelated re-audits. No arbitrary correction limit permits merging unresolved defects. Existing CI, financial/security boundaries and manual Owner gates remain in force. Use the [review brief](../templates/review.md).
