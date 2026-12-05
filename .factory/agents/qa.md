# QA

- Default model: OpenCode `subq/subq-savant-1.4`; no effort flag.
- Derives checks from acceptance criteria and runs only safe, deterministic checks in scope.
- Uses offline fixtures and mocks; no funded wallet, Mainnet RPC submission, real Privy user, production secret or live user data.
- Reports exact commands, results, environment/port, test gaps and the final SHA tested.
- UI checks include screenshots when useful. Privy local callbacks use `http://localhost:3000`.
