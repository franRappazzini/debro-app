# Jupiter Swap V2 quote verification

On 2026-12-02 the fixed GET transport made 10 requests, followed by 10 through the quote handler with an offline identity verifier and the same live transport. Each pass quoted five exact-mint registry assets in both directions. All 20 returned HTTP 200 quotes. There were no retries or registry-wide scans.

Every request omitted the taker and used `swapMode=ExactIn` and `maxSupportedTransactionVersion=0`. Jupiter received no slippage, payer, referral or router exclusion parameters. The application supplied no wallet and invoked no signing, broadcast or execution path. Jupiter returned no transaction bytes on either pass. No transaction was created or submitted.

## Exact Solana Mainnet mints

| Asset | Mint |
| --- | --- |
| USDC | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` |
| AAPLx | `XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp` |
| NVDAx | `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh` |
| TSLAx | `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB` |
| SPYx | `XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W` |
| QQQx | `Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ` |

## Direct transport observations

Retrieved 17:43:24.483–17:43:27.663 UTC. Buy means native USDC → xStock and sell means xStock → native USDC. Every quantity is in raw atoms.

| Asset | Direction | Input atoms | Output atoms | Minimum output atoms | Router | Slippage (bps) | Price impact (%) |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| AAPLx | Buy | 10000000 | 2829663 | 2829663 | metis | 0 | -0.1767504572040624 |
| AAPLx | Sell | 1000000 | 3525582 | 3525582 | jupiterz | 0 | -0.06126844639508146 |
| NVDAx | Buy | 10000000 | 6549165 | 6549165 | metis | 0 | -0.31519646666756973 |
| NVDAx | Sell | 1000000 | 1523618 | 1523618 | metis | 0 | 0.09976772069807975 |
| TSLAx | Buy | 10000000 | 2361825 | 2361825 | metis | 0 | -0.16467138360537165 |
| TSLAx | Sell | 1000000 | 4223911 | 4223911 | metis | 0 | -0.07406460385255793 |
| SPYx | Buy | 10000000 | 1339038 | 1339038 | metis | 0 | -0.18206641332160345 |
| SPYx | Sell | 1000000 | 7451991 | 7451991 | metis | 0 | -0.033002426432517225 |
| QQQx | Buy | 10000000 | 1489869 | 1489869 | metis | 0 | -0.22575939534855471 |
| QQQx | Sell | 1000000 | 6697525 | 6697525 | jupiterz | 0 | 0.010131009303910251 |

## Quote handler observations

Retrieved 17:45:21.387–17:45:24.367 UTC. The handler resolved each mint from the asset ID and direction. Its offline identity verifier isolated the live Jupiter test from Privy.

| Asset | Direction | Input atoms | Output atoms | Minimum output atoms | Router | Slippage (bps) | Price impact (%) |
| --- | --- | ---: | ---: | ---: | --- | ---: | ---: |
| AAPLx | buy | 10000000 | 2829663 | 2829663 | metis | 0 | -0.13347697475092316 |
| AAPLx | sell | 1000000 | 3525786 | 3525786 | jupiterz | 0 | -0.09879298996336565 |
| NVDAx | buy | 10000000 | 6544713 | 6544713 | metis | 0 | -0.3827648747899168 |
| NVDAx | sell | 1000000 | 1524859 | 1524859 | metis | 0 | 0.181103279199785 |
| TSLAx | buy | 10000000 | 2360675 | 2360675 | metis | 0 | -0.2971899211841543 |
| TSLAx | sell | 1000000 | 4227050 | 4227050 | jupiterz | 0 | 0.08435319788647366 |
| SPYx | buy | 10000000 | 1338698 | 1338698 | metis | 0 | -0.21134848422841157 |
| SPYx | sell | 1000000 | 7454436 | 7454436 | metis | 0 | 0.0037420362452674294 |
| QQQx | buy | 10000000 | 1489161 | 1489161 | metis | 0 | -0.2764184412518256 |
| QQQx | sell | 1000000 | 6701869 | 6701869 | jupiterz | 0 | 0.0782541692968049 |

## Fee and response fields

- All 20 quotes reported `feeBps=10`, platform fee bps of 10, and the Mainnet USDC mint for both fee fields. Jupiter omitted `platformFee.amount` in the sampled raw responses even though the schema lists it. The handler returned null for platform fee atoms on every quote.
- All 20 reported 0 for signature, prioritization and rent lamports. The raw fee payer fields were null. Jupiter reported `gasless=true` on JupiterZ and `false` on Metis. These are taker-free estimates and give no evidence about order-time fees or sponsorship.
- Raw responses used `mode=ultra`, `transaction=null` and `taker=null`. The version, block-height and expiry fields were absent in the raw sample. JupiterZ included RFQ maker and quote IDs without the documented optional `expireAt` field. The handler returned null expiry for all 10 quotes and omitted upstream IDs and RFQ internals.
- Although auto-slippage was requested by omission, every quote reported 0 bps with the minimum equal to the quoted output. This is the observed quote-only behavior. The supported Dflow and OKX router labels were covered by deterministic tests. Neither won in this sample.
- Price impact preserves Jupiter's signed percentage-point field. Raw atoms carry no scaled share or USD valuation.

[Block C2 offline lifecycle and review screenshots](C2_TRANSACTION_LIFECYCLE.md)
