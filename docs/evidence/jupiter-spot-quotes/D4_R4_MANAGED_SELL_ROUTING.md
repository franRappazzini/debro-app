# D4-R.4 managed Mainnet sell routing

## Scope and baseline

This investigation starts from `gecko-mainnet` commit
`b94ee18f04acb3e087fd968fb647f78238da0236`. It is read-only: no transaction
was signed, submitted or broadcast, and no funds moved. The reported protected
Preview Sell of 286,420 raw AAPLx atoms to native USDC with Auto slippage
produced a Metis/Raydium CLMM `simulation_evidence` /
`simulation-effects` / `unexpected-wallet-cpi` result, a DFlow/Whirlpools
`managed-exact-input-unestablished` result, and then an HTTP 400.

## Live reproduction and root cause

The public Jupiter Swap V2 order endpoint and the public Mainnet RPC were used
without Preview credentials. A current public AAPLx holder with at least
286,420 atoms requested the same Sell pair and amount. At slot `478344431`
Jupiter returned a Metis packet routed through Raydium CLMM with:

| Field | Value |
| --- | --- |
| Input | 286,420 AAPLx atoms |
| Quoted output | 993,403 USDC atoms |
| Provider minimum | 983,468 USDC atoms |
| Returned slippage | 100 bps |
| Fee rate | 10 bps |

The unsigned packet simulated successfully (`err: null`). Its Metis route CPI
group contained the exact Token-2022 input debit, a USDC credit of 994,397
atoms to the taker's associated token account, and one further instruction:

- SPL Token `transfer` (opcode 3), source: the taker's USDC associated token
  account, destination: a separate USDC fee account, authority: the taker,
  amount: 994 atoms.

That instruction is the 10-bps platform fee
(`floor(994397 * 10 / 10000) = 994`). The taker's net USDC credit is
`994397 - 994 = 993403`, exactly the quoted output. `validateManagedTrace()`
previously accepted only two wallet-facing shapes: a debit from the input ATA
and a credit to the output ATA. A fee sweep from the output ATA matched
neither, so it failed at `unexpected-wallet-cpi`. This is the exact rejected
instruction class for the observed Metis/Raydium CLMM sale.

The fix admits only that declared fee sweep: it must come from the output ATA,
be authorized by the taker, use the output token program (and the legacy Token
program for an unchecked transfer), bind the output mint and decimals when
checked, and target a non-protected account. The summed fee must not exceed
`gross output * order feeBps / 10000`, and the net output after the fee must
still meet the greater of the instruction-derived and provider minimums. Any
other wallet CPI still fails. A fee above the declared rate reports the new
`unexpected-managed-platform-fee` reason.

## DFlow ExactIn format

A real DFlow-only Sell packet was resolved from the same public wallet and
amount. Its 113-byte `DF1ow...` instruction has discriminator
`f8c69e91e17587c8`, which the Carbon DFlow Aggregator V4 decoder (generated
from the on-chain IDL) identifies as `Swap`. Borsh decoding gives:

- `actions` length 3: `RecordId` with a 76-byte id, `IncludeAccount`, and
  `WhirlpoolsSwapV2 { amount: 286420, a_to_b: true, orchestrator_flags: 1 }`.
- `quoted_out_amount`: 993,380.
- `slippage_bps`: 100.
- `platform_fee_bps`: 10.

Unlike the Jupiter managed envelope, the entry point has no aggregate input
amount. Input is encoded per action, and the action enum contains roughly one
hundred variants including wraps, transfers, fee operations, dynamic routes and
metadata. The decoder fixes only the first six accounts; remaining accounts are
action-dependent. Exact total input and the full account/authority contract
therefore cannot be independently established from this envelope without a
reviewed semantic table for every admitted action and its account layout.
DFlow remains fail-closed with `managed-exact-input-unestablished`.

## Fallback HTTP 400

The 400 was reproduced against the public endpoint:
`{"error":"Failed to get quotes"}`. It occurs when the remaining router set
cannot quote, for example with `excludeRouters=metis,dflow,okx` (JupiterZ only)
or with every router excluded. The request itself is well formed. The response
is a provider no-route outcome, so it is now classified as `jupiter_no_route`
instead of a generic HTTP rejection. Primary diagnostics keep the last
route-specific failure, so a final transport refusal no longer hides an earlier
simulation or inspection failure.

## Verification

- Real `planInvestment` Sell path at slot `478347752` with a public holder:
  `direct-user-funded`, Metis `managed-swap-v0`, simulated output 994,168,
  instruction minimum 984,226, 10-bps trading fee and a completed managed
  settlement commitment.
- `node --test tests/mainnet-sell-routing.test.mts`: observed trace accepted;
  over-rate fee, unauthorized authority, wrong program, protected destination,
  wrong checked mint and below-minimum net output rejected.
- `node --test tests/jupiter-order-inspection.test.mts`: full affected planner,
  policy and simulation suite.
- `node --test tests/d4-r-finalized-mainnet.test.mts`: finalized Mainnet
  purchase fixture remains accepted.

## Remaining blockers

This workspace has no protected-Preview credentials, Vercel logs, canary
database, `JUPITER_API_KEY` or dedicated Mainnet RPC. The exact Preview packet
could not be replayed, and the enrolled wallet no longer exposes the same
AAPLx token account. Reproducing the exact packet needs a read-only Preview
diagnostic export (raw order JSON plus simulation result) or its sanitized
Vercel/PostgreSQL evidence, and a dedicated Mainnet RPC. The public holder and
public RPC used here establish the same Metis instruction class, not the
Preview's private journal state.
