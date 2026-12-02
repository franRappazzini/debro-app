# Public Mainnet mint read — 2026-12-02

The Human Owner authorized a narrow exception to the development Mainnet baseline for public, read-only checks of these six mint accounts. No user wallets were queried. `getGenesisHash` returned `5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d`; one finalized `getMultipleAccounts` response was read at slot `476576720`. All six accounts were initialized, owned by Token-2022 (`TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb`), and had eight decimals and a `scaledUiAmountConfig` extension.

| Asset | Mint | Multiplier | New multiplier | Effective timestamp |
| --- | --- | --- | --- | --- |
| AAPLx | `XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp` | 1.0032690125398187 | 1.0038023030588032 | 1794447000 |
| NVDAx | `Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh` | 1.001701196801074 | 1.0028200945446666 | 1796175000 |
| QQQx | `Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ` | 1.0027250296551051 | 1.0034560758968376 | 1789858800 |
| SPYx | `XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W` | 1.0057321559499792 | 1.007474126658766 | 1793454300 |
| TSLAx | `XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB` | 1 | 1 | 0 |
| VTIx | `XsssYEQjzxBCFgvYFFNuhJFBeHNdLWYeUSP8F45cDr9` | 1.0100563088016958 | 1.0118352175152903 | 1790382600 |

These are observed configuration values, not a determination of the active multiplier at the bank's Clock time. The Clock account was not read under this six-mint authorization. These observations do not establish the denomination of CoinGecko prices and cannot justify valuation or execution. This check did not verify Mainnet USDC.

## USDC and Clock verification

Under the Human Owner's additional bounded read-only authorization, a finalized `getMultipleAccounts` request returned Mainnet USDC and Clock together at slot `476584558`, after verifying the Mainnet genesis hash above. The Circle-listed native Mainnet USDC mint `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` was initialized, owned by the legacy Token Program `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA`, and had six decimals. The Clock sysvar reported Unix timestamp `1796217932`. This is public mint metadata, not a wallet or transaction check.

A separate finalized Devnet mint read at slot `528678833`, after the full Devnet genesis hash was verified, found Circle's Devnet USDC mint `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` initialized, owned by the same legacy Token Program, and using six decimals. Circle publishes both mint addresses in its [USDC contract address list](https://developers.circle.com/stablecoins/usdc-contract-addresses). These observations do not activate Mainnet functionality.

The six xStock mints were subsequently reread together with Clock at finalized slot `476585563` (Clock Unix timestamp `1796218145`), after another Mainnet genesis check. The effective multipliers at that bank were AAPLx `1.0038023030588032`, NVDAx `1.0028200945446666`, QQQx `1.0034560758968376`, SPYx `1.007474126658766`, TSLAx `1`, and VTIx `1.0118352175152903`. The mint and Clock snapshot establishes which multiplier was effective at that slot only; it does not establish price denomination.
