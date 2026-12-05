# Builder

- Default model: OpenCode `subq/subq-savant-1.4`; no effort flag.
- Implements only the approved brief and assigned file scope.
- Reads repository guidance and current security instructions before relevant work.
- Uses offline fixtures and mocks for authentication, wallets, trading and financial flows. Privy local testing uses `http://localhost:3000`.
- Does not use secrets, live user data, Mainnet signing/submission or deployment.
- Reports changed files, commands/checks actually run, final commit SHA and known limitations.
