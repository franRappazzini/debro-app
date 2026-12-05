# D4-R.3 order routing, slippage settings and managed sale review

Offline evidence for the Owner-approved Buy/Sell order settings and Jupiter
routing parity work. No Mainnet signing, submission, live quote or deployment
was used.

## Behavior

- Order discovery starts unrestricted across Metis, JupiterZ, DFlow and OKX.
  Every packet still passes independent inspection and simulation before it
  can be selected.
- Automatic slippage is the default. The order request omits `slippageBps`.
- An explicit custom tolerance is an exact integer from 10 to 500 bps
  (0.1%–5%) and is sent unchanged. The provider's returned slippage may not
  exceed it. A violation is reported as `policy_slippage`; it is never retried
  with a wider value.
- The Buy/Sell ticket has a collapsed `Order settings` disclosure directly
  above the primary action. Expanded it offers Auto/Custom, Auto guidance,
  0.5%/1%/2% presets, a 0.1%–5% entry in 0.01% steps, and the higher-slippage
  warning above 1%. A change invalidates the current quote and requotes the
  same input and direction.
- Review displays the exact input, estimated and minimum output, returned
  slippage, price impact, trading-fee rate and additional network cost.
- Managed ExactIn sales are no longer rejected before inspection as a
  `simulation_profile`. The general planning path supports them with an exact
  input debit and the independently verified on-chain minimum.
- A temporary canary policy may still require a fixed sale output. Managed
  ExactIn establishes a floor, not a hard maximum, so the canary rejects it
  with `policy_sale_output_unverified`. This is the remaining Owner decision
  for canary managed sales; it does not block general managed sale support.
- Protected Preview responses keep sanitized attempts when no plan exists and
  now expose a precise failure class (`no-provider-route`,
  `unsupported-format`, `simulation-failure`, `insufficient-network-funds`,
  `slippage-restriction`, `canary-restriction`, `rate-limit`, `timeout`,
  `provider-failure`, `insufficient-balance`, `stale-evidence`) alongside the
  legacy reason.

## Checks actually run

| Check | Result |
| --- | --- |
| `node --test` | 421 passed, 2 skipped (PostgreSQL-dependent). |
| `npx tsc --noEmit` | Passed. |
| `npm run lint` | Passed. |
| `npm run build` | Passed. |
| `node scripts/check-investment-browser.mjs <page> --canary --signing --lifecycle` | Passed: purchase and recovered sale completion modals, historical suppression, navigation, reload, Escape focus restoration, portfolio refresh and expired-order dismissal. |
| `node scripts/check-investment-browser.mjs <page> --canary --signing` | Passed: executable review recovery, exact request keys and amount, one sign-only request, SDK rejection, cancellation, timeout, late reply, validated signed bytes and disabled-execution reload. |

The offline browser fixture server is `scripts/serve-discover-fixture.mjs`
(`--signing` for the canary ticket). It listens on `http://127.0.0.1:3199` as
implemented by the existing harness. The Orca tab needs the synthetic cookie
written by the fixture server.

## Screenshots

| Surface | Desktop | Mobile |
| --- | --- | --- |
| Order ticket | [1440px](d4-r/ticket-desktop.png) | [390px](d4-r/ticket-mobile.png) |
| Order settings expanded | [1440px](d4-r/order-settings-desktop.png) | [390px](d4-r/order-settings-mobile.png) |
| Processing | [1440px](d4-r/processing-desktop.png) | [390px](d4-r/processing-mobile.png) |
| Extended processing | [1440px](d4-r/checking-desktop.png) | [390px](d4-r/checking-mobile.png) |
| Verified purchase completion | [1440px](d4-r/success-desktop.png) | [390px](d4-r/success-mobile.png) |
| Verified sale completion | [1440px](d4-r/sale-success-desktop.png) | [390px](d4-r/sale-success-mobile.png) |
| Unsubmitted expiry | [1440px](d4-r/expired-desktop.png) | [390px](d4-r/expired-mobile.png) |
| Portfolio refresh | [1440px](d4-r/portfolio-desktop.png) | [390px](d4-r/portfolio-mobile.png) |

## Remaining limitations

- Live Jupiter route verification is still a residual blocker. The default
  unrestricted router set is exercised with offline fixtures only.
- Canary managed sales remain blocked until an instruction-level hard maximum
  output can be established or the Owner approves a different safe policy.
- The custom slippage HTTP field is available on the protected plan and review
  routes. The legacy read-only canary order path keeps its fixed JupiterZ
  policy.
