# Mainnet mint verification for Block B1

On 2026-12-02, three bounded requests to Solana's public Mainnet RPC checked the genesis hash, fetched six exact-address mint accounts and the Clock in a single finalized `jsonParsed` batch, and cross-checked all six mint accounts in a finalized base64 batch. The base64 request used the parsed slot as its lower bound. The reads used public mint and sysvar addresses only. Block B1 made no Jupiter quote or order requests and used no user wallet, simulation, signature or broadcast.

- Mainnet genesis was `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`.
- The parsed batch was observed at 17:59:54.745 UTC. The RPC reported API version `4.4.2` and finalized slot `476661293`. Clock's embedded slot matched the response context and its Unix timestamp was `1796234394`.
- The base64 batch was at finalized slot `476662239`. Initialization, decimals, owners and the raw Token-2022 extension inventory agreed with the parsed batch. The scaled extension's binary64 multipliers and signed effective timestamps also agreed.

| Asset | Exact mint | Program | Initialized | Decimals | Stored multiplier | Scheduled multiplier | Effective at (Unix) | Effective at observed Clock |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| Native USDC | `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` | SPL Token | Yes | 6 | — | — | — | Unscaled |
| AAPLx | `XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp` | Token-2022 | Yes | 8 | 1.0032690125398187 | 1.0038023030588032 | 1794447000 | 1.0038023030588032 |
| NVDAx | `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh` | Token-2022 | Yes | 8 | 1.001701196801074 | 1.0028200945446666 | 1796175000 | 1.0028200945446666 |
| TSLAx | `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB` | Token-2022 | Yes | 8 | 1 | 1 | 0 | 1 |
| SPYx | `XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W` | Token-2022 | Yes | 8 | 1.0057321559499792 | 1.007474126658766 | 1793454300 | 1.007474126658766 |
| QQQx | `Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ` | Token-2022 | Yes | 8 | 1.0027250296551051 | 1.0034560758968376 | 1789858800 | 1.0034560758968376 |

SPL Token owner was `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`. Token-2022 owner was `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`. The USDC mint was 82 bytes with no TLV extensions. It had a mint authority (`BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG`) and a freeze authority (`7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar`).

Offline replay through the shared converter produced `1.0038023` AAPLx, `1.00282009` NVDAx, `1` TSLAx, `1.00747412` SPYx and `1.00345607` QQQx for `100000000` raw atoms each. Native USDC decimal `1` converted to exactly `1000000` atoms.

## xStock extension and authority observations

All five xStocks had base mint authority `7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj` and freeze authority `JDq14BWvqCRFNu1krb12bcRpbGtJZ1FLEakMw6FdxJNs`. The following fields were shared as of the sampled slot.

| Extension | TLV ID | Observed state and consequence |
| --- | ---: | --- |
| Metadata pointer | 18 | Points to the mint itself. Authority is the shared address ending `UFvEq`. |
| Permanent delegate | 12 | Delegate is the shared address ending `UFvEq`. The mint-wide delegate can authorize transfers and burns even when it is separate from the token-account owner. |
| Default account state | 6 | New accounts start initialized. The freeze authority can still freeze individual accounts. A mint read cannot establish an account's state. |
| Scaled UI Amount | 25 | Authority is `S7vYFFWH6BjJyEsdrPQpqpYTqLTrPRK6KW3VwsJuRaS`. Multipliers affect display. Public transfer instruction amounts are raw atoms. |
| Pausable | 26 | Unpaused. Pause authority is the base freeze authority. Pausing can prevent transfers, minting and burning. |
| Confidential transfer mint | 4 | Authority ends `UFvEq`. Automatic approval was disabled and auditor key was null. Confidential account operations require separate review. |
| Transfer hook | 14 | Hook program was null. Authority ends `UFvEq` and can change the hook configuration. |
| Token metadata | 19 | On-mint metadata. Variable TLV payload length was 163–166 bytes. |

The shared `UFvEq` address is `5aMNNLQJwAEeoemTEMkv5NVjqKwvvefRYCQ5Z67HFvEq`. No transfer-fee, non-transferable, interest-bearing or mint-close extension appeared in these six accounts. This snapshot describes mint configuration. An inspection of a real order still needs the actual token accounts, authorities and instruction effects.

[Solana Scaled UI Amount integration guide](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide) · [Token-2022 extension types](https://github.com/solana-program/token-2022/blob/1836d3e50b3cf1f001d2980652c96e6ea983a1f5/interface/src/extension/mod.rs)
