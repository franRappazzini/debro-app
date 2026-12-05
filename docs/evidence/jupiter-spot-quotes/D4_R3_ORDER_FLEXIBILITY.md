# D4-R.3 order routing, slippage settings and managed sale review

Offline evidence for the Owner-approved Buy/Sell order settings and Jupiter
routing parity work. No Mainnet signing, submission, live quote or deployment
was used.

## Behavior

- Order discovery starts unrestricted across Metis, JupiterZ, DFlow and OKX.
  Every packet still passes independent inspection and simulation before it
  can be selected. A router rejected for a slippage violation is only excluded
  from the next bounded attempt; the retry keeps the exact same Custom value or
  continues to omit the parameter for Auto.
- Automatic slippage is the default. The order request omits `slippageBps`.
- An explicit custom tolerance is an exact integer from 10 to 500 bps
  (0.1%–5%) and is sent unchanged. The provider's returned slippage may not
  exceed it. A violation is reported as `policy_slippage` and is never retried
  with a wider value.
- A JupiterZ-only request is a fixed-output RFQ packet. It carries no
  slippage parameter, and its zero effective slippage is validated separately
  from the requested tolerance. Managed requests keep the exact requested
  value.
- The requested setting (Auto or the exact Custom bps) is persisted in the
  immutable canary review payload and in the approved intent terms. Review
  replay with the same idempotency key rejects a different setting, including
  after a concurrent save. Reservation, approval, signing and submission all
  revalidate with the persisted ceiling, so an approved Custom value above the
  automatic 100 bps ceiling can still reach reservation while historical
  Auto-only reviews keep their original behavior.
- The Buy/Sell ticket has a collapsed `Order settings` disclosure directly
  above the primary action. Expanded it offers Auto/Custom, Auto guidance,
  0.5%/1%/2% presets, a 0.1%–5% entry in 0.01% steps, and the higher-slippage
  warning above 1%. A change invalidates the current quote and requotes the
  same input and direction. Invalid typed text disables submission instead of
  leaving a stale tolerance applied, and the error appears after blur rather
  than on every keystroke.
- Review displays the exact input, estimated and minimum output, the chosen
  slippage tolerance (with Jupiter's effective value when it differs), signed
  price impact, trading-fee rate and additional network cost. The same row
  order is used in the plan and non-plan layouts.
- Managed ExactIn sales are no longer rejected before inspection as a
  `simulation_profile`. The general planning path supports them with an exact
  input debit and the independently verified on-chain minimum.
- A temporary canary policy may still require a fixed sale output. Managed
  ExactIn establishes a floor, not a hard maximum, so the canary rejects it
  with `policy_sale_output_unverified` and `{actual, limit}` metadata. The
  most specific canary diagnostic is preserved even when a later fallback
  attempt fails for a generic transport reason.
- Protected Preview responses keep sanitized attempts when no plan exists,
  including the ticket route, and expose a precise failure class
  (`no-provider-route`, `unsupported-format`, `simulation-failure`,
  `insufficient-network-funds`, `slippage-restriction`, `canary-restriction`,
  `rate-limit`, `timeout`, `provider-failure`, `insufficient-balance`,
  `stale-evidence`) alongside the legacy reason. Insufficient lamports from a
  simulation error map to `insufficient-network-funds`.

## Canary maximum-output decision (not applied)

The hard 2,000,000-atom (2 USDC) finalized sale output cap remains in force.
Managed ExactIn only encodes a minimum-output floor, so neither a quote nor a
simulation below 2 USDC proves a hard maximum at settlement. The smallest
Owner-approved change that would admit variable-output managed sales is a
**2 USDC quoted-output cap for variable sales only**: the canary could accept a
managed sale whose quoted and simulated output is at most 2,000,000 atoms
while still enforcing exact input debit and the on-chain minimum. This is
documented only and is not applied. It is not a settlement guarantee: realized
output can exceed the quoted amount, so the finalized-output check would still
have to treat any excess as an incident rather than a success.

## Checks actually run

Final verification used Node v26.13.1.

| Check | Result |
| --- | --- |
| `node --test` | 421 passed, 2 skipped (PostgreSQL-dependent). |
| `bash scripts/check-transaction-postgres.sh` | 97 passed, 0 skipped, including the historical campaign and a Custom 500 bps review through reservation, signing and submission. |
| `npx tsc --noEmit` | Passed. |
| `npm run lint` | Passed. |
| `npm run build` | Passed. |

The offline browser fixture server is `scripts/serve-discover-fixture.mjs`.
It now accepts `--port`, and the browser harness accepts `--origin` and
`--d4-r3`, so both fixture lifecycles can use `http://localhost:3000` and a
dedicated D4-R.3 evidence directory without changing environment variables.

## Screenshots

No screenshot was regenerated in this correction round. The historical D4-R
captures were restored to their pre-candidate bytes, and the two
`order-settings-*.png` captures from the candidate were removed because they
did not show the expanded Order settings surface. The browser harness could
not authenticate against the reused non-signing build in this environment
(the fixture app id is compiled at build time), and the full signing lifecycle
was not rerun. The D4-R.3 UI therefore has no valid committed visual evidence
yet; the behavior is covered by the source and unit tests only.

## Remaining limitations

- Live Jupiter route verification is still a residual blocker. The default
  unrestricted router set is exercised with offline fixtures only.
- Canary managed sales remain blocked until an instruction-level hard maximum
  output can be established or the Owner approves a different safe policy.
- The legacy read-only canary review path has no execution terms to bind a
  Custom tolerance to, so it rejects Custom explicitly instead of silently
  downgrading it to Auto.
