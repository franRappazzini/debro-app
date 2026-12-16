# Jupiter and xStocks market-data contract review

Evidence for [#299](https://github.com/franRappazzini/debro-app/issues/299) and the [migration audit](jupiter-market-data-migration.md). Public documentation and OpenAPI schemas reviewed on 2026-12-16; offline verification used development at `679725bdd5bbf44c46975adb0d2bf2e00cc965b9`.

**Disposition.** The documented request shapes, exact-mint matching and nullable fields support offline work for [#300](https://github.com/franRappazzini/debro-app/issues/300) and [#301](https://github.com/franRappazzini/debro-app/issues/301). Live use depends on the Owner's separate activation decision. Account limits and effective organization scope, real coverage and latency, Token-2022 price basis, and applicable usage rights are unverified. This review made no authenticated Jupiter data requests. The prior bounded public xStocks catalog request returned HTTP 403. There was no retry or alternate access attempt in this review.

## Jupiter request contracts

- **Price V3** uses `GET https://api.jup.ag/price/v3?ids=<mint1>,<mint2>`. Deduplicate exact Solana mint addresses and limit each request to 50. The response is an object keyed by mint. Jupiter derives observations from on-chain swaps and may omit assets without recent trades (the guide cites seven days) or that fail reliability checks. A requested mint absent from a valid response is an omission with unknown cause. An error response or malformed row is a separate failure. The endpoint provides current USD price and 24-hour change. It has no historical series or interval parameter. [Price guide](https://developers.jup.ag/docs/price), [Price OpenAPI reference](https://developers.jup.ag/docs/api-reference/price).
- **Tokens V2** uses `GET https://api.jup.ag/tokens/v2/search?query=<mint1>,<mint2>` with up to 100 comma-separated mints. The response is an array; join each object to the requested mint by exact `id`. Search also supports names and symbols, which are unsuitable for admission or identity fallback. Accept enrichment only after checking expected decimals and token program against verified registry or RPC evidence. Ignore unsolicited mints. Treat duplicate rows for a requested mint as ambiguous rather than picking one. [Tokens search OpenAPI reference](https://developers.jup.ag/docs/api-reference/tokens/search), [Token information guide](https://developers.jup.ag/docs/tokens/token-information).
- Both references specify `x-api-key` for authenticated access. A future authorized adapter must keep it on the server. Jupiter also documents a keyless tier; its public availability supplies no evidence of DeBro's organization limits, rights or coverage. [API keys](https://developers.jup.ag/docs/portal/api-keys), [Rate limits](https://developers.jup.ag/docs/portal/rate-limits).

## Field contract and coverage

The coverage column describes documented response behavior and repository evidence. Live field counts across the 110-mint universe are **unmeasured** for both Jupiter endpoints. A documentation example only supports a fixture.

| Field | Units and interpretation | Availability and fixture treatment |
| --- | --- | --- |
| Price V3 mint key and `decimals` | Exact Solana mint and integer decimal count | Object entry may be omitted. Check decimals against the known mint and keep requested identity. Price V3 supplies no token program. |
| Price V3 `usdPrice` | Indicative USD per provider token unit. The denominator for mints with a non-unit Scaled UI Amount multiplier is unspecified. | Require a finite positive number for a valid price. Withhold token valuation if the quantity and price bases cannot be matched. |
| Price V3 `priceChange24h` | Percentage points. A value of 1.29 represents 1.29%. | Nullable. Preserve individually unavailable values and preserve a verified zero change. Keep it with the same exact-mint price observation. |
| Price V3 `liquidity` | Documented USD liquidity across pools | Listed in the Price V3 row schema. Keep provider provenance and do not map it to CoinGecko reserves. |
| Price V3 `createdAt`, `blockId` | Token creation timestamp and nullable provider block reference | `createdAt` is unrelated to price age. Record retrieval time independently. The guide describes checking the current slot, while the schema calls `blockId` a block ID. Confirm its slot/height mapping and the event it dates before deriving observation age. |
| Tokens V2 `id`, `tokenProgram`, `decimals`, `name`, `symbol`, `icon`, `isVerified` | Mint, on-chain program and decimals, optional public enrichment | Search results may be partial. The row schema declares no required fields. Require an exact ID, matching program and integer decimals before accepting enrichment. Provider verification supplies no authority to admit an asset or classify an underlying security. |
| Tokens V2 `updatedAt`, `createdAt`, `firstPool.createdAt`, `priceBlockId` | Record last update, token creation, first pool creation and a block reference for the Tokens price | Keep retrieval time, record update and price reference distinct. A record update gives no timestamp for an individual statistic or trade. |
| Tokens V2 `mcap`, `fdv`, `liquidity`, `usdPrice` | USD values as documented; liquidity, market cap and FDV describe the token. Supply and price methodology for scaled mints is unresolved. | Nullable. Report absent or invalid values as unavailable. Keep indicative price sourced from Price V3; Tokens V2 price supplies no fallback with established basis. Token FDV is distinct from the underlying issuer's valuation. |
| Tokens V2 `stats24h` (also `stats5m`, `stats1h`, `stats6h`) | Window summaries. The schema describes numeric buy/sell and organic volumes, changes and activity counts. It leaves volume currency, normalization and aggregation methodology unspecified. | Windows and fields can be null or absent. Leave USD volume and change fields with unverified units unavailable for display. A missing side cannot be substituted with zero for a total. These summaries provide no historical series. |
| Tokens V2 `circSupply`, `totalSupply` | Nullable provider numbers with undocumented raw/scaled basis | Do not map to exact raw atoms or use to derive a compatible token valuation. |
| xStocks issuer asset and Solana deployment | Issuer asset ID, symbol, token ISIN, underlying identity, and chain-specific contract address | Local snapshot covers 108 verified mints. The snapshot has no populated issuer class; issuer schema capability does not supply missing evidence. Live catalog parity awaits authorized access. |
| xStocks `price-data` | Symbol-scoped issuer reference with cached on-chain inputs and Nasdaq/Blue Ocean inputs described by the provider | No exact-mint Solana price basis or timestamp established for this endpoint. Keep the underlying equity and token observations distinct. |
| Solana balance, mint and Clock | Raw integer atoms, verified program and decimals, active/scheduled multiplier and Unix effective time | Verify cluster and read mint and Clock at a trusted commitment. Keep exact atoms for holdings, authorization and settlement. Synthetic non-unit and scheduled fixtures establish local handling only. |

Sources: [Price OpenAPI reference](https://developers.jup.ag/docs/api-reference/price), [Jupiter token schema](https://developers.jup.ag/docs/api-reference/tokens/search), [xStocks asset schema](https://docs.xstocks.fi/apis/openapi/assets/get_public_assets_by_symbol), [xStocks prices](https://docs.xstocks.fi/apis/openapi/assets/get_public_assets_price_data_by_symbol), [xStocks developer guide](https://docs.xstocks.fi/developers), [Solana Scaled UI Amount integration](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide).

Solana distinguishes block height and slot, and `getBlockTime` accepts a slot. Retain a validated block reference for provider ordering when comparable. Null, implausible or unverified references cannot establish observation freshness. A retrieval TTL measures time since the read, which can succeed with an old observation. [Solana getBlockHeight](https://solana.com/developers/docs/rpc/http/getblockheight), [getSlot](https://solana.com/developers/docs/rpc/http/getslot), [getBlockTime](https://solana.com/developers/docs/rpc/http/getblocktime).

The issuer documents `/public/assets` for catalog reads and per-symbol detail with a deployment list. Its general guide describes public access without authentication, while the list/detail OpenAPI pages show an API-key scheme. This discrepancy and the observed 403 leave effective access unresolved. Use the existing verified issuer evidence for fixture identity. [Issuer catalog](https://docs.xstocks.fi/apis/openapi/assets/list_public_assets), [issuer asset details](https://docs.xstocks.fi/apis/openapi/assets/get_public_assets_by_symbol), [developer guide](https://docs.xstocks.fi/developers).

### Raw and scaled valuation

For a synthetic holding of 100,000,000 atoms at eight decimals, the raw decimal quantity is 1. A multiplier of 1.5 gives a displayed quantity of 1.5. With independently established compatible bases, 1 raw unit × 150 USD per raw unit and 1.5 scaled units × 100 USD per scaled unit both value the holding at 150 USD. Multiplying the scaled quantity by the raw-basis price would give 225 USD. Use exact decimal arithmetic for the valuation and the existing verified Solana conversion for display quantities. Select the scheduled multiplier at its effective chain time; expire old amount evidence at that boundary and withhold value until pricing and quantity bases are compatible again. Neither similar underlying equity prices nor observations at a unit multiplier discriminate the two provider bases. [Solana extension and state](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount), [integration guide](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide).

## Account limits and fixture budgets

Jupiter publishes a 60-second sliding main bucket per organization. Keyless, Free, Developer, Launch and Pro are listed at 30, 60, 600, 3,000 and 9,000 requests/minute respectively, with custom Enterprise terms. Price, Tokens and Swap order/build traffic share the main bucket. Swap V2 execute has its own bucket. Additional gateway rules can constrain IP, key or team. Published paid credit weights are 1 for Price V3 and 10 for Tokens V2 search. Free credits are listed as unlimited subject to throttling. These are public tier descriptions. DeBro's actual tier, rules and cross-environment organization membership were not verified. [Jupiter rate limits](https://developers.jup.ag/docs/portal/rate-limits), [plans and endpoint costs](https://developers.jup.ag/docs/portal/plans), [firewall](https://developers.jup.ag/docs/portal/firewall).

Current development code supplies a default **local** canary coordinator capacity of 30/minute. It persists admission under an environment-qualified main-bucket scope using the existing PostgreSQL quota table. Different environment keys or scopes do not prove separation at Jupiter. For fixture modeling, the existing one-fifth reserve leaves an optional ceiling of 24 requests/minute at a capacity of 30, assuming no interactive traffic in that local window. Reuse optional admission behavior with injected capacity and a common fixture scope for cross-instance tests. Fail closed for optional traffic when admission is unavailable. Each retry consumes another admission. The current quote and execute behavior and trade quota policy are outside this work.

On a 429, observe the shared cooldown and defer optional traffic. `x-ratelimit-reset` gives Unix seconds for the next available slot. A valid `Retry-After` may be an HTTP date or a delay; wait until the later valid deadline. Missing or malformed headers give no proof of capacity. A second request in the same read after 429 would consume scarce capacity. For other transient failures, a fixture can model at most one retry if admission, cancellation and the original deadline permit it. [Rate limit headers](https://developers.jup.ag/docs/portal/rate-limits#rate-limit-headers), [HTTP Retry-After](https://www.rfc-editor.org/rfc/rfc9110.html#name-retry-after).

| Fixture dataset | Starting retrieval TTL | Proposed stale/degraded behavior |
| --- | --- | --- |
| Price and 24-hour change | 60 seconds | Up to 15 minutes explicitly stale for market display if compatible evidence exists. Withhold valuation when basis or observation recency is unresolved. |
| Token stats | 5 minutes | Up to 15 minutes labelled stale where usable; shed stats refresh before price under optional quota pressure. |
| Token metadata | 24 hours | Fall back to bundled verified identity on expiry or failure. Use the same Tokens V2 response for stats and metadata when both are due. |
| Confirmed omission in a valid response | 60 seconds | Retry on a subsequent eligible miss after expiry. Errors, cancellation, malformed and ambiguous rows do not create negative-cache evidence. |

At 110 distinct mints including SOL and USDC, the **modeled** cold full-catalog bound is `ceil(110/50) + ceil(110/100) = 5` calls before retries, of which three are Price V3. Cold single-mint detail would use at most two calls. A warm full-to-detail read, route transition or wallet switch adds zero calls while the same public observations remain fresh on that instance. A full price refresh each minute and Tokens refresh every five minutes model 3.4 requests/minute and 7 paid credits/minute per independently warm instance. Independent cold instances can duplicate work. Shared admission limits upstream attempts; an instance-local observation cache cannot deduplicate across instances. These are fixture parameters and budget expectations, with no production TTL, shared-store approval or provider retention grant implied.

## Reproducible offline evidence

From the reviewed baseline, this check derives the exact budget denominator from the committed snapshot and the two public reference mints shown in the Price schema. It requires no credentials or network.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const assets = JSON.parse(readFileSync('lib/market-data/verified-assets.snapshot.json', 'utf8'))
const registryMints = new Set(assets.map(asset => asset.mint))
assert.equal(registryMints.size, assets.length)
const requestedMints = new Set([
  ...registryMints,
  'So11111111111111111111111111111111111111112',
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
])
assert.equal(requestedMints.size, 110)
console.log({
  registry: registryMints.size,
  withReferences: requestedMints.size,
  priceBatches: Math.ceil(requestedMints.size / 50),
  tokensBatches: Math.ceil(requestedMints.size / 100),
})
JS
node --test tests/xstocks-mint-amounts.test.mts tests/jupiter-request-coordinator.test.mts
```

Observed output on Node 26.13.1 was 108 registry mints, 110 with references, 3 Price batches and 2 Tokens batches. All 29 existing tests passed, including non-unit and scheduled multipliers, wrong network and decimals, exact raw amounts, optional trading reserve, 429 without retry, reset/Retry-After parsing and shared-store failure handling. These tests establish repository behavior under fixtures. The [#292 audit](jupiter-market-data-migration.md) records existing CoinGecko budget evidence; this review has no live Jupiter latency or coverage sample.

## Verification and activation gates

- **Account data.** Use the Owner's existing authorized read-only dashboard evidence and credential scope to identify the Jupiter organization, effective plan, gateway caps and the mapping of environments to buckets. Compare the expected allocation with sanitized rate-limit headers from permitted normal reads. Preserve the interactive reserve across environments sharing any one organization. A key name or a successful response cannot prove a dedicated bucket.
- **Coverage and basis.** If authorized under the applicable terms, run one sequential full pass of three Price and two Tokens batches in a read-only scope, with a deadline per request and no stress traffic. Stop on 401/403, and defer on 429 following the later applicable retry/reset deadline. Record date, provider/endpoint/schema, requested and matched counts, omitted mints, duplicate or invalid identities, field-level availability, null and stale references, and the SOL/USDC results. Identify lightly traded cases using evidence or record their status as unknown. Probe for a stable provider slot/height interpretation against authorized exact-chain RPC data. Establish raw/scaled basis using matched, same-mint, comparable on-chain trades and verified mint/Clock state at non-unit and scheduled boundaries, or written provider confirmation. Keep latency observations internal unless Jupiter permits dissemination. Any published evidence should be sanitized and limited to what the agreement permits.
- **Usage rights.** The public Jupiter SDK/API license is swap-oriented. It contains limits on sharing API outputs (§3.2d), publishing performance information (§3.2f) and combining API and outside content (§3.2g), as well as API attribution (§2.3) and product attribution (§8.4). The published materials do not establish DeBro's market-data agreement or permitted cache/retention windows. Obtain the applicable Jupiter terms and provider clarification for market display, co-display or combination with xStocks, TradingView or other data, transformation, in-memory cache and any retained or exported evidence, deletion, and endpoint-specific attribution. The xStocks website terms cover website informational materials; confirm separately whether the issuer and any third-party feed terms permit redistribution, co-display, caching, retention and attribution. The public schema establishes how to call an endpoint, not entitlement to use the output. [Jupiter SDK/API Agreement](https://developers.jup.ag/docs/legal/sdk-api-license-agreement), [integrator guidance](https://developers.jup.ag/docs/legal), [xStocks website Terms of Service](https://xstocks.fi/documents/xstocks-terms-of-service.pdf).
- **Disposition.** Proceed with isolated fixtures and keep unresolved fields unavailable. Keep live activation on hold until account allocation and coordination, relevant field coverage and freshness, compatible price units, rights and attribution, and applicable environment isolation are verified and accepted by the Owner. The current CoinGecko path and existing Swap V2 behavior provide the rollback boundary; this document makes no runtime changes.
