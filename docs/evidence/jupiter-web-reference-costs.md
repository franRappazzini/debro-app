# Jupiter SOL and USDC reference costs

[#311](https://github.com/franRappazzini/debro-app/issues/311) prepares a Price V3 source for the web completion dialog. The deployed `/api/trading/reference-costs` route still requires the existing authenticated canary session and reads SOL and USDC together from CoinGecko's `/simple/price` endpoint. The browser query enables only after a finalized investment produces a nonzero native cost. The current executable preview and review display use order, simulation and settlement terms on their existing paths.

The candidate source uses the same instance's public Price V3 cache and optional admission. It requests SOL using Jupiter's documented wrapped-SOL mint `So11111111111111111111111111111111111111112` at nine decimals and Solana Mainnet USDC at `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` at six. It accepts a fresh observation and separate evidence for its exact mint, program, decimals, network, block, compatible price unit, and observation time. It expires the reference at the earliest of evidence expiry, two minutes from verified observation, or the Price V3 freshness deadline. Jupiter describes `blockId` as the computation block and recommends comparing it with the current slot. Verify its live chain reference and observation timing before translating it into an age. `createdAt` dates mint creation. [Jupiter Price V3 guide](https://developers.jup.ag/docs/price).

The candidate dialog presents the confirmed SOL fee in native units. When the SOL reference is current, it also presents an indicative USD equivalent. When the USDC reference is independently current, the details include the indicative USDC equivalent at the observed rate. The conversion uses exact decimal arithmetic until presentation rounding. A sub-millionth cost displays as less than 0.000001. Missing or stale evidence leaves the affected equivalent unavailable. The equivalent is derived from a copy of the finalized amount and never enters settlement, consent, the executable floor, or a receipt.

## Offline verification

```sh
node --test tests/jupiter-market-adapters.test.mts tests/settled-cost-reference.test.mts \
  tests/investment-completion.test.mts tests/investment-order-review-path.test.mjs \
  tests/investment-history.test.mts
```

- The first cold targeted read for both mints used one Price V3 request. Omitting USDC preserved the valid SOL reference. Once the observations aged out, one 429 response left both fields unavailable and a repeated read in cooldown sent zero requests.
- Warming all 110 price references on the same instance used three Price V3 requests. The subsequent completion read and local presentation recalculations sent zero additional provider requests.
- An edited ticket leaves the settled reference query disabled, and an explicit Review sends one existing executable-order request. A component fixture exercised current and stale candidate prices, a USDC depeg, exact receipt amounts and the legacy response. The fallback kept the exact native fee visible.
- The fixtures use synthetic responses and price-timing evidence. They made zero live provider requests.

For the combined offline browser fixture, fill the existing `/api/trading/reference-costs` response with the result of `readJupiterReferenceCosts({ price: adapters.price, basisForPrice })` using synthetic mint and block evidence. The default production route has no Jupiter caller. Any approved cutover needs independently established live price units and recency, verified organization quota and usage rights, and isolated Development persistence. Keep the current route as the rollback path if prices, evidence or quota coordination are unavailable.
