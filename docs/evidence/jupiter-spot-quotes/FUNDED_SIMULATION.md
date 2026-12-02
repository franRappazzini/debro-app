# Block B3 funded Mainnet simulation

**SIMULATION VERIFIED** A wallet with exactly 10 native USDC and zero SOL obtained and simulated JupiterZ purchases of AAPLx and SPYx. These samples used a Jupiter-funded output ATA and a market-maker fee payer. The real wallet retained its entire balance. The results are unsigned, non-broadcasting evidence for these packets.

## Reproduce

```sh
NO_DNA=1 node --env-file=.env.local scripts/inspect-jupiter-orders.mts mai4UpkXtgnufcY2ttbBdbaLnxE1ySCMvFyoW7vzNft --funded
```

This opt-in mode checks Mainnet genesis and the exact balance of the owner-authorized wallet. It submits at most four order GET requests per run with a 1.2-second gap and stops at HTTP 429. It begins with default routing, and uses documented router exclusions in diagnostics only. Inputs stay at 10,000,000 native USDC atoms. No custom payer, referral, fee or signing parameters were supplied. Each packet must match B2 structural inspection and the known RFQ signer, writable-account and program profile. The attempt sends the original packet to Solana RPC at confirmed commitment with `encoding=base64`, `sigVerify=false`, `innerInstructions=true`, `replaceRecentBlockhash=false` and the latest independently checked `minContextSlot`. It requests all relevant writable account snapshots. The RPC method simulates against a bank without broadcasting. [RPC contract](https://solana.com/developers/docs/rpc/http/simulatetransaction) · [Jupiter order contract](https://developers.jup.ag/docs/api-reference/swap/order)

## Observed wallet and orders

**LIVE VERIFIED** The native USDC ATA `8uYWxXwk3zEd6mkY3ssXo5X6aQcE31kLH1Gjdwu4em3c` was initialized and held 10,000,000 raw atoms. Its token-account owner was the authorized wallet, its mint was `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`, and the account program was the legacy SPL Token program. At finalized slots `476697411` before and `476697477` after the validated run, SOL stayed 0, USDC stayed 10,000,000 atoms, and all five tracked xStocks stayed at 0 atoms. The later finalized inventory at slots `476698095–476698096` verified the single legacy USDC account and zero Token-2022 accounts.

Eight requests across the discovery and validated runs produced seven packets and one JupiterZ-only AAPLx HTTP 400. The successful validated AAPLx and SPYx packets came from JupiterZ-isolated requests. The discovery default-routed AAPLx packet reported `gasless=true` with a maker fee payer, but its ATA instruction and metadata both assigned output rent to the taker. That version did not enter the discovery simulation profile. Its zero-SOL eligibility is unsupported. A discovery SPYx packet returned RPC success and was superseded by a fully reconciled SPYx sample. [Sanitized observations and slots](FUNDED_OBSERVATIONS.ndjson)

| Route | Order and payer evidence | Simulation | ALT evidence |
| --- | --- | --- | --- |
| JupiterZ, AAPLx | **LIVE VERIFIED** Sponsored-rent v0. Maker in slot 0 paid signature and priority, Jupiter rent wallet in slot 1 funded the ATA, and taker was in slot 2. All slots were empty. A separate default route assigned rent to the taker. | **SIMULATION VERIFIED** Sponsored-rent sample debited 10,000,000 USDC atoms, credited 2,793,704 AAPLx atoms and left taker SOL at 0. | **LIVE VERIFIED** No ALT references. |
| JupiterZ, SPYx | **LIVE VERIFIED** Sponsored-rent v0 with the same three signer roles. All slots were empty. | **SIMULATION VERIFIED** Debited 10,000,000 USDC atoms, credited 1,321,983 SPYx atoms and left taker SOL at 0. | **LIVE VERIFIED** No ALT references. |
| Metis, AAPLx | **LIVE VERIFIED** Three funded v0 packets reported automatic sponsorship. The Jupiter wallet was the wire fee payer and reported priority/rent payer. The other required signer was the taker. | **UNSUPPORTED** One packet had extra account operations and failed static inspection. The other two had an unreviewed Jupiter Aggregator instruction and did not enter simulation. Funded effects, rent and user debit remain unresolved. | **LIVE VERIFIED** Three tables resolved in the rejected packet at slot `476696688`, and two in each later order at `476697425` and `476697439`. Ownership, activation, indices and canonical resolution passed. Simulation comparison was **NOT OBSERVED**. |
| Dflow and OKX | **NOT OBSERVED** in these samples. | **NOT OBSERVED** | **NOT OBSERVED** |

## Reconciled simulation effects

Both validated samples consumed the full authorized ExactIn quantity and credited the quoted minimum and net output. Both debited the maker for the RPC-reported signature plus priority fees and the Jupiter rent wallet for the new ATA. All remaining lamport balances were unchanged and all four token-account deltas reconciled. The older pre-account snapshots were one slot behind the simulation banks, at `476697459` and `476697475`. The native pre/post token and lamport arrays are indexed to the same simulation bank and were cross-checked against those binary pre snapshots and simulated post snapshots. Binary snapshots validate account and authority layout with that slot limitation. They do not make the older reads atomic with simulation.

| Evidence | AAPLx | SPYx |
| --- | ---: | ---: |
| Simulation slot | 476697460 | 476697476 |
| Compute units consumed | 38,297 | 36,797 |
| USDC before → after (atoms) | 10,000,000 → 0 | 10,000,000 → 0 |
| xStock before → after (atoms) | 0 → 2,793,704 | 0 → 1,321,983 |
| xStock Scaled UI Amount from fresh B1 evidence | 0.02804326 | 0.01331863 |
| Taker SOL before → after (lamports) | 0 → 0 | 0 → 0 |
| Maker signature + priority fee debit (lamports) | 15,000 + 1,894 | 15,000 + 1,723 |
| Jupiter rent payer debit (lamports) | 1,559,560 | 1,559,560 |
| New ATA allocation and credit | 179 bytes, 1,559,560 lamports | 179 bytes, 1,559,560 lamports |

**SIMULATION VERIFIED** The new Token-2022 accounts had ImmutableOwner (7), TransferHookAccount (15, idle) and PausableAccount (27). Mint extension requirements plus ImmutableOwner independently predicted the 179-byte allocation, which the System create-account CPI and returned binary account both confirmed. A public RPC rent-exemption lookup for 179 bytes returned 1,559,560 lamports. The ATA CPI used the Jupiter rent payer and initialized the exact taker/mint. The rent transfer was 71,120 lamports above the provider's 1,488,440-lamport estimate in both samples, with zero taker contribution. The evidence establishes the difference for these simulated packets. Provider intent and other routes remain outside that finding. [Token-2022 required account extensions](https://github.com/solana-program/token-2022/blob/1836d3e50b3cf1f001d2980652c96e6ea983a1f5/interface/src/extension/mod.rs#L1296)

The six reviewed CPI operations were Token-2022 size query, System account creation, immutable-owner and account initialization, then a legacy SPL Token USDC transfer and a Token-2022 checked xStock transfer. Taker and maker token owners and mints matched, and the account snapshots showed no delegate, close authority or frozen-state changes. The reported 119 bps total fee included a stated 10 bps platform component with unknown fee atoms. The CPI trace showed no separate taker fee transfer. It establishes exact net trade effects and provider SOL costs, while the precise composition of the rate and recovery in pricing remains unverified. Gasless routing still has costs.

## Launch constraints

**BLOCKED** The samples leave provider and user signing, managed execution, finality, funded sell, automatic Metis runtime effects and production fee ceilings unverified. A repeatable UI should disclose which accounts pay rent and decline unsupported routes. Sell-side runtime verification needs separately authorized xStock funding. This buy-side diagnostic required no additional funding.

If Block C is authorized, start with quote presentation and an offline lifecycle. Give each operation a DeBro operation ID. Keep Jupiter's request ID separately for provider correlation and bind it to the original message commitment. Verify the taker's signature against the exact approved message and signer slot. Track missing provider signatures separately from the taker signature. For JupiterZ, the maker occupies slot zero and the eventual first signature is the on-chain transaction ID. Record and verify that signature when available, then independently reconcile the original message, all signer roles, exact effects and finality. In ambiguity, retain the reservation until landing or authorized full-window absence evidence. Independent order, blockhash, mint freshness, simulation and approval gates remain required.

No transaction was signed, executed or broadcast. No on-chain account or ALT was created or modified by the diagnostic.
