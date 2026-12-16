# Issue 186 — verified token-account links to Solana Explorer

## Scope

Portfolio holdings and Asset Detail Positions link each verified token account of a
position to `explorer.solana.com`. Links use only accounts already read from the
finalized RPC snapshot: exact mint, owner inside the verified wallet set and the
account's own token program. No account is created, consolidated or transferred and
no extra RPC is issued for a link.

## Behaviour

- The server reader derives the ATA locally (cached per owner/mint/program) and marks
  `isAta` on the existing token-account evidence. ATA status is never assumed on the client.
- Every backing account is listed, ATA first. An ATA link never implies that it holds the
  whole position: a second anchor is rendered for each other account.
- Links are separate anchors, never nested in the mobile row link; desktop and mobile
  both keep row navigation to the asset page.
- Mainnet URLs have no cluster parameter; Devnet URLs use `?cluster=devnet`.
- Token-2022 and SPL Token are labelled from the account's own program; the ATA seed
  includes that program.
- A Mainnet snapshot exposes only the selected wallet's accounts. A Devnet snapshot
  exposes only the verified associated wallet set.
- Invalid addresses and positions without a verified account never become links; the
  empty state is explained instead.

## Verification (actual results, 2026-12-08)

| Command | Result |
| --- | --- |
| `npm run typecheck` | Passed |
| `npm run lint` | Passed, no findings |
| `npm test` | 511 tests, 495 passed, 0 failed, 16 skipped (pre-existing skips) |
| `npm run build` | Passed |
| `node scripts/check-auth-http.mjs` | 141 offline HTTP checks passed against the built application |

Targeted test coverage:

- `tests/explorer.test.mts` — cluster-explicit URLs, invalid address rejection, exact
  mint/owner filtering, ATA ordering without replacing non-ATA accounts, duplicate
  collapse, unknown ATA status, empty wallet set.
- `tests/token-account-links.test.mjs` — distinct accessible name and external-link
  attributes per account, ATA/non-ATA labelling, Token-2022 vs SPL Token, Devnet
  cluster, explained placeholder and no fabricated link.
- `tests/portfolio-ui.test.mjs` — mobile row anchor closes before the explorer links and
  row navigation remains; Mainnet links stay inside the selected wallet; Devnet URLs
  carry the cluster parameter.
- `tests/asset-activity.test.mjs` — Positions expose links for the selected asset and
  omit them when no verified account exists.
- `tests/portfolio.test.mts` — the reader marks `isAta` only for the derived address,
  per wallet and per token program.

## Limitations

Mobile and desktop layouts were verified through rendered-component tests of the real
components; no live-wallet browser session was used. No live Mainnet funds were read,
moved or signed in this task. Exact-head CI is recorded on the pull request.
