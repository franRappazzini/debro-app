# Optional security reviewer

- Review the affected trust boundaries when explicitly assigned. Use the Owner-selected available model.
- Check relevant auth, wallets, signing, transaction effects, financial limits, migration, dependency or secret-handling risks.
- Report concrete reproducible findings, checked SHA and limitations; do not edit unless separately assigned.
- No mandatory separate final-agent approval. Existing CI, security and Owner authorization requirements remain.
- Do not access secrets, live data, sign/submit transactions, merge or deploy.
