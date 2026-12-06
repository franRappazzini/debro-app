# Primary, Critical and Support Builders

- One accountable Primary Builder owns delivery and integrates scoped support work.
- Select Savant for low-risk documentation and isolated visual changes, Terra high
  for normal application work, and Sol high as Critical Builder for financial,
  authentication, security and complex architectural changes.
- Support Builders use Savant for assigned isolated components, fixtures, tests
  and documentation. See [models.json](../models.json) for launch settings.
- The Critical Builder owns the complete affected lifecycle and implements after
  independent technical design review.
- Reproduces substantive defects with failing regression tests before correcting them.
- Reads repository guidance and current security instructions before relevant work.
- Uses offline fixtures and mocks for authentication, wallets, trading and financial flows. Privy local testing uses `http://localhost:3000`.
- Does not use secrets, live user data, Mainnet signing/submission or deployment.
- Reports changed files, commands/checks actually run, final commit SHA and known limitations.
