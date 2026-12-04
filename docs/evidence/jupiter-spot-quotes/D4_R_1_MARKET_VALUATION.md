# D4-R.1 market valuation investigation

Status: blocked; implementation and cross-surface verification are incomplete.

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

## Outstanding verification

- Obtain authoritative confirmation of the Price V3 denomination for scaled tokens and its behavior when the multiplier changes or configuration is omitted.
- Implement and test shared Home and Portfolio valuation, including partial responses and refresh failures.
- Implement and test settled SOL expenditure and a valid USDC reference in completion details.
- Record CI results for the implementation; baseline checks do not validate the requested change.

## Baseline local checks at 795a6076

- `npm run lint`, `npm run typecheck`, and `npm run build` passed.
- `npm test`: 392 passed, 2 skipped, 0 failed.
- The audit reported 12 high and 0 critical findings. With `DEBRO_AUDIT_CONTEXT=development`, all 12 matched the temporary scoped exception; the strict-context run failed.
- `node scripts/check-auth-http.mjs --skip-build` failed at line 145: expected HTTP 200, received 401. This local build used the existing `.env.local`, rather than CI's synthetic build configuration. The failure was not diagnosed and does not establish the CI result.
