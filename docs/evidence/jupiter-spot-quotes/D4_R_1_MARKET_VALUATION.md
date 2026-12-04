# D4-R.1 market valuation investigation

Status: implementation under review. The Owner has deferred enrolled-wallet and protected Preview validation until after manual merge and a read-only deployment.

## CoinGecko Wallet API access check

On 2026-12-04, a read-only request to the documented Wallet balances endpoint with `networks=solana&per_page=100` and the locally configured development CoinGecko Pro key returned HTTP 200 in 1,639 ms. The request used a public Solana address, not the enrolled Owner wallet. This establishes endpoint access for that key only; it does not verify the separate Mainnet Preview credential or the Owner wallet balances, scaled units, prices or values. The local environment does not contain the dedicated Preview key or enrolled wallet configuration. The runbook prohibits substituting the normal credential for the isolated Preview credential. No wallet response or sensitive user record is included here.

## Live Price V3 evidence

At 2026-12-04 approximately 20:10 UTC, a read-only, keyless request to `https://api.jup.ag/price/v3` with all five verified mint addresses returned HTTP 200. No wallet or transaction was involved. Values below are observations, not current prices.

| Asset | Mint | usdPrice | usdPricePrescaled | effective newMultiplier | blockId |
| --- | --- | ---: | ---: | ---: | ---: |
| AAPLx | XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp | 344.66623067289913 | 345.97675613605287 | 1.0038023030588032 | 477502558 |
| NVDAx | Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh | 137.7177080320669 | 138.1060849891921 | 1.0028200945446666 | 477503080 |
| TSLAx | XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB | 408.9603424671509 | absent | absent | 477503080 |
| SPYx | XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W | 726.9572167593774 | 732.3905870729409 | 1.007474126658766 | 477503089 |
| QQQx | Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ | 654.9545569873791 | 657.2181296453072 | 1.0034560758968376 | 477503077 |

All responses reported eight decimals. For the four entries with `scaledUiConfig`, `usdPricePrescaled` equals `usdPrice * newMultiplier` within floating-point precision, and the reported effective times precede the observation. TSLAx returned no scaled configuration. This is empirical evidence, not a documented guarantee of either field's denomination. In particular, the [Price API reference](https://developers.jup.ag/docs/api-reference/price/index) does not define `scaledUiConfig` or `usdPricePrescaled`, or specify whether `usdPrice` is per scaled or unscaled unit. The Jupiter documentation MCP was searched for both names and scaled UI denomination; it did not return a Price V3 contract for these fields. The denomination must be confirmed before changing financial valuation.

The [Price API documentation](https://developers.jup.ag/docs/price/index) says responses are keyed by mint, omit tokens without reliable prices, and batch up to 50 mints. Price, Swap and Token requests share the main [rate-limit bucket](https://developers.jup.ag/docs/portal/rate-limits). Keyless access is documented at 0.5 requests per second and keyed free access at 1 request per second.

## Conditional calculation

The [Solana Scaled UI Amount implementation](https://github.com/solana-program/token-2022/blob/HEAD/interface/src/extension/scaled_ui_amount/mod.rs) computes `trunc(raw * effective multiplier) / 10^decimals`. With the observed AAPLx multiplier, 286,420 atoms gives 0.00287509 displayed units. **If** Jupiter confirms that `usdPrice` is USD per scaled displayed unit, multiplying by 344.66623067289913 yields approximately $0.99094643, or $0.99 when displayed to cents. Without that confirmation this is a conditional example, not validated market value.

## CoinGecko implementation and verification

- The isolated Mainnet portfolio uses the existing environment-specific CoinGecko Pro client. It requests every Solana wallet page, checks the response wallet and page totals, rejects duplicate entries and matches USDC and verified xStocks by exact mint. `balance_raw` supplies atom quantities. Native SOL is identified by the Solana native-token type.
- For each supported xStock, finalized RPC supplies mint and Clock evidence. The adapter checks the provider balance against either the raw base quantity or the on-chain scaled quantity, and checks `value_usd` against `balance * price_usd`. It withholds price and value when these checks fail. When the provider balance is in base units, the displayed unit price is derived from the provider value and the verified scaled quantity. This is an indicative consistency check, not a provider guarantee of scaled-token semantics.
- Home and Portfolio share a private query refreshed every 60 seconds. Indicative balances are fresh for at most 120 seconds after retrieval and 180 seconds after CoinGecko’s Solana `last_updated_at`; the larger bound permits a normal polling interval, up to 60 seconds of indexing lag and request latency. These are display limits, not a provider freshness guarantee. The actual provider timestamp is preserved and the oldest page observation is used. A missing, malformed, or implausibly future observation makes balances unavailable; an empty response without a Solana observation cannot establish zero. A successfully observed empty wallet is labeled as indexed data, not verified spendable funds. Previous balances may be retained only as stale after failure. The 30-second trading mint-evidence deadline remains separate and unchanged. A known future multiplier change makes the position stale and its valuation unavailable at the scheduled boundary until refreshed.
- The server verifies the enrolled wallet association independently of the indexer and returns that association, with its own verification timestamp, even if CoinGecko fails. A valid session and an association verified within 120 seconds are required for wallet selection and copying; stale indexed balances alone do not block them. The investment ticket obtains fresh RPC account and reservation evidence on demand from a separately authenticated endpoint. Planning, simulation, reservation and reconciliation remain on their existing paths. Settlement invalidates both the portfolio and ticket-balance queries, while the ticket retains the verified transaction result.
- Completed costs use reconciled user-paid native network and setup costs, including a funding leg when present. A fresh CoinGecko SOL/USD and USDC/USD reference converts those costs to an estimated USDC equivalent without a peg assumption; missing references show unavailable. Exact SOL is retained in Cost details.
- Offline regression fixtures follow the documented and observed wallet response shape; their balances, multiplier and prices are synthetic, not the Owner wallet response. They cover exact atoms, pagination, mismatched values, duplicate entries and scaled conversion. The prior public-address endpoint check above is the only live Wallet API evidence collected in this workspace.

## Deferred Owner validation

After the Owner's protected read-only Preview deployment, validate the dedicated credential and enrolled wallet response, including 9 USDC, 0.040653342 SOL, 286,420 AAPLx atoms, the effective multiplier, scaled quantity, provider price/value consistency, pagination and latency. Compare Home and Portfolio and verify indexer catch-up following an independently authorized settlement. No enrolled-wallet response, current balances or live Preview UI has been verified in this worktree. No deployment or transaction was performed.

## Implementation checks

- `npm run lint` and `npm run typecheck` passed.
- Synthetic production build and offline authentication HTTP verification passed (141 checks).
- Development-context audit passed under the existing temporary exception: 12 high and 0 critical findings. This is not a strict-context pass.
- `npm test`: 402 passed, 2 skipped, 0 failed, including freshness, wallet-association and initial-indexer-failure regressions. The Home and Portfolio share the same query and valuation hook; browser and live-wallet comparison remain deferred.

## Baseline local checks at 795a6076

- `npm run lint`, `npm run typecheck`, and `npm run build` passed.
- `npm test`: 392 passed, 2 skipped, 0 failed.
- The audit reported 12 high and 0 critical findings. With `DEBRO_AUDIT_CONTEXT=development`, all 12 matched the temporary scoped exception; the strict-context run failed.
- `node scripts/check-auth-http.mjs --skip-build` failed at line 145: expected HTTP 200, received 401. This local build used the existing `.env.local`, rather than CI's synthetic build configuration. The failure was not diagnosed and does not establish the CI result.
