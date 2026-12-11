# Solana transfers — verified capability matrix

Issue: [#190](https://github.com/franRappazzini/debro-app/issues/190). Provider facts verified 2026-12-10 against the
installed dependencies and the official Privy documentation (Privy Docs MCP, `https://docs.privy.io`).

## Installed contracts

- `@privy-io/react-auth@3.52.1` (`package-lock.json`)
- `@privy-io/node@0.42.0`
- `@privy-io/api-types@0.28.0` (transitive)
- `@solana/kit@5.5.1`, `@solana-program/system@0.10.0`, `@solana-program/token@0.9.0` (already installed; no new dependency)

The latest published `@privy-io/react-auth@3.53.0` was also unpacked and inspected: it adds no transfer,
withdraw, off-ramp or payout modal. Its Solana exports remain the funding hooks, the standard-wallet signing hooks
and `useTransfer` (a wallet action request and signing flow). Exports inspected in
`node_modules/@privy-io/react-auth/dist/dts/`:

| Export | Kind | Solana transfer relevance |
| --- | --- | --- |
| `useTransfer().transfer(walletId, params)` | Wallet action request API | Sends tokens from an embedded wallet to a destination address after the user signs with their Privy signer. Resolves as soon as the action is created; `status` is `pending`, not a modal. |
| `useWalletActions().getAction(walletId, actionId)` | Wallet action status | Reads the provider action status (`pending`, `succeeded`, `failed`, `rejected`). |
| `useWalletActions().listActions(walletId, query)` | Wallet action list | Correlates an action by `reference_id` when the id was lost. |
| `useWallets()` | Connected standard wallets | Returns `ConnectedStandardSolanaWallet` for connected embedded and external Solana wallets. |
| `useSignTransaction()` | Standard-wallet signing | `signTransaction({ transaction, wallet, chain })` for any connected standard wallet; the wallet keeps its own approval UI. |
| `useFundWallet()`, `useAddFunds()`, `useDepositFunds()`, `useDepositAddress()` | Funding (inbound) | Deposit/onramp only; cannot withdraw. |
| `useEarn().withdraw()` | Earn vault withdrawal | Withdraws from a configured yield vault, not a general wallet transfer. |

There is no withdraw, off-ramp, payout or send-funds modal hook in the installed React SDK. Fiat payouts are a
server-side API (`privy.wallets().payout().fiat().create()` / `POST /v1/wallets/{wallet_id}/payout/fiat`), not a
modal.

Official documentation used:

- https://docs.privy.io/wallets/actions/transfer/overview
- https://docs.privy.io/wallets/actions/transfer/usage
- https://docs.privy.io/wallets/actions/overview (wallet action APIs, lifecycle, authorization signatures)
- https://docs.privy.io/wallets/using-wallets/solana/send-a-transaction
- https://docs.privy.io/financial-flows/payouts/overview
- https://docs.privy.io/financial-flows/transfers/fiat-payouts/overview
- https://docs.privy.io/financial-flows/transfers/fiat-payouts/setup
- https://docs.privy.io/financial-flows/transfers/fiat-payouts/execute-payout
- https://docs.privy.io/wallets/funding/consumer-onramp-modal/overview

## Capability matrix

| Flow | Provider surface | Native modal? | Source wallet | Network | Assets | Status in DeBro |
| --- | --- | --- | --- | --- | --- | --- |
| Crypto transfer, embedded wallet | `useTransfer` wallet action + Privy signing UI | No; the request is provider-executed and user-signed, the form is DeBro's | Embedded Solana wallet owned by the authenticated user | `solana` (Mainnet in the Mainnet Preview) | Native SOL, USDC, custom SPL mint via `asset_address` | Implemented for legacy SPL and unscaled mints. Status is read with `getAction`/`listActions`. |
| Crypto transfer, external wallet or Token-2022/scaled asset | DeBro-prepared v0 packet + `useSignTransaction` standard-wallet signing + server broadcast | No; the wallet shows its own approval | Any connected Wallet Standard Solana wallet at the exact associated address (Phantom, Solflare, Backpack, Jupiter, WalletConnect, embedded) | `solana:mainnet` capability | Native SOL, USDC, legacy SPL, Token-2022 when mint extensions permit exact transferChecked | Implemented. Destination ATA is created idempotently when missing. |
| Fiat payout to a bank account | Node SDK/REST `payout/fiat` + Bridge | No | Privy wallet with a verified KYC/KYB entity | `solana` source listed for `ousd`, `usdc`, `usdt`, `usdb`, `eurc` | Bank account registered through the API | Deferred by the Owner until after the hackathon; requires authorized Bridge server-side configuration, entity verification and a bank-account flow. Not shown in the transfer UI. |
| Token-2022 with effect-changing extensions | Standard Solana transaction path | No | Connected standard wallet | Mainnet | Mint-dependent | Explicitly rejected with a distinct message when a transfer hook is configured, a transfer fee exists, the mint is paused, or the default account state is frozen. Other extensions are allowed and simulation verifies the result. |

Token-2022 evidence (read-only Mainnet RPC, `getAccountInfo` jsonParsed for AAPLx
`XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp`): `metadataPointer`, `permanentDelegate`,
`defaultAccountState: initialized`, `scaledUiAmountConfig`, `pausableConfig: not paused`,
`confidentialTransferMint`, `transferHook` with `programId: null`, `tokenMetadata`, no `transferFeeConfig`.
This is the actual xStock shape, so xStocks are transferable through `transferChecked` with exact raw atoms.

## Implementation contract

- Entry points: "Transfer funds" beside "Deposit funds" in the wallet funds panel and the account menu.
- Launch requires a fresh server-verified Mainnet association (`/api/portfolio?view=association`) and the
  selected associated wallet, and the Owner-enabled capability (`DEBRO_CANARY_WITHDRAW_ENABLED=true`, retained
  name; it enables crypto transfers only, never fiat payouts). The capability is disabled by default. It is an
  activation flag, independent of the legacy audit attestation used for funding, and it is not evidence that
  the current Privy-only Preview is Vercel-protected.
- There is no embedded-only capability gate. A source wallet is eligible by its exact associated address;
  external wallets connect through Wallet Standard and are matched by address plus a `solana:mainnet`
  capability, never by brand. If the selected wallet is not connected, the dialog shows a reconnect action
  and never falls back to another wallet.
- Before launch, one preflight (`/api/trading/transfer-capacity?wallet=…`) re-verifies the Privy session and
  association and refuses to start while the wallet has an unresolved DeBro reservation.
- The form collects asset, exact amount and Solana recipient using the DeBro input/chip primitives. There is
  one interface for all source wallets, no bank/fiat option and no duplicate review. The CTA is "Transfer".
- Path selection: the Privy transfer action is used only for embedded wallets with legacy SPL or native
  assets. External wallets and Token-2022/scaled mints use a reviewed packet; both paths show the same form.
- Standard path: `POST /api/trading/transfer` `{action:"prepare"}` re-verifies the session/association, reads a
  fresh wallet portfolio, re-checks reservations, re-reads the mint and Clock, converts the typed UI amount to
  exact raw atoms, derives the recipient ATA, builds only the necessary instructions
  (idempotent ATA create when missing, then `transferChecked` per verified source account, or one System
  transfer for SOL), sets the wallet as fee payer, reads `getFeeForMessage`, estimates rent, and simulates.
- Signing is sign-only through the standard wallet hook; the wallet's approval is the consent surface. The
  DeBro dialog leaves the top layer while a wallet/Privy prompt is open and returns afterwards.
- `{action:"submit"}` independently re-reads the verified asset, converts the amount again, re-checks
  reservations and validates the signed packet before broadcast: exactly one signer and fee payer (the wallet),
  the planned ATA creation, per-source transfer amounts, exact destination ATA, mint, authority, decimals and
  total, and no instruction other than the planned transfers plus wallet-added ComputeBudget limit/price. A
  valid blockhash is required. Ambiguous send results keep the known signature and are never resent blindly.
- `{action:"status"}` reads `getSignatureStatuses`. A confirmed status with no execution error is success;
  an execution error is failure. A missing status stays pending: it is reported expired only when the
  blockhash is invalid *and* the finalized block height has passed the packet's last valid block height, so a
  processed-but-unconfirmed packet is never declared "no funds moved". Confirmed is not treated as finalized;
  the UI does not wait for finalization.
- A stored standard attempt keeps the unsigned packet and its message identity. If the wallet response was
  lost, a bounded newest-first history scan compares the resolved core packet (fee payer, signers, blockhash
  and instructions, tolerating wallet-added ComputeBudget); null or failed reads are inconclusive, never
  absence. Absence is reported only after the whole possible slot window was scanned and the same
  finalization-past-expiry proof holds. No ambiguous resubmission.
- The signature is derived locally from the signed packet before the submit request, so a lost submit
  response reconciles by signature instead of a history scan. The server derives the same signature from the
  first signature slot and the dialog rejects any mismatch.
- The fee of the final signed message is read before broadcast (it includes any wallet-added priority-fee
  instructions) and a message above 0.01 SOL is refused rather than silently paid.
- Embedded attempts keep the provider UUID `nonce` and `reference_id`, and are reconciled through the action
  status or list. A new transfer is permitted only after a terminal provider outcome.
- Provider/action status is polled only while the dialog is open, with 750ms → 1.5s → 2s backoff and a 30s
  foreground budget. On timeout the transfer stays genuinely pending with an explicit safe recheck. Closing
  stops every timer; the identity persists in tab-scoped `sessionStorage` keyed by wallet and resumes on reopen.
- On a confirmed success, one scoped portfolio refresh and the wallet-scoped P&L invalidation run once, with a
  bounded (max three) catch-up refresh if the finalized indexer has not yet reflected the debit. Closing after
  settlement does not refresh again. The success view shows the amount, abbreviated recipient, Done and an
  Explorer link only when the provider/chain returned a verified signature.

## Configuration requirements and limits

- Gas and account rent are paid by the user's own wallet balance. DeBro configures no app-pays gas
  sponsorship, fee sponsorship, developer fee or commission for this flow.
- The unresolved-reservation preflight is advisory, not atomic with signing or broadcast: a new DeBro trade
  reservation or another transfer could still interleave after the check, and a transfer pending from an
  earlier session is not a DeBro ledger entry. DeBro cannot globally lock a direct external wallet action.
  This residual is documented for Owner activation review rather than presented as a guarantee.
- Privy documents `reference_id` as a correlation identifier and `nonce` as replay protection for a signed
  wallet action request; neither is documented as an idempotency key for a new transfer call. The embedded path
  therefore never resubmits an unresolved attempt: it keeps the identity and only reconciles status.
- Transfer-fee mints are not offered because the recipient credit would differ from the requested amount; a
  configured transfer hook is not offered because it needs extra accounts. Both are reported explicitly
  instead of being silently hidden.
- The status read is public chain data keyed by signature and is not additionally bound to the requesting
  wallet; the app only polls signatures it created. The rent shown before signing is an estimate from the
  source account size; simulation enforces the actual requirement.
- Fiat payouts additionally require a verified KYC/KYB entity, a Bridge API key with server-side flows enabled,
  and a registered bank account. None of that is configured or authorized here.

## Owner-only next steps

- Merge the focused PR and enable `DEBRO_CANARY_WITHDRAW_ENABLED=true` (crypto transfers only) in the isolated
  Mainnet Preview.
- Authenticated user-authorized live acceptance for both an embedded wallet and an external wallet (the Owner
  may use their own wallets for a minimal live test). Agents never sign or move Mainnet funds.
- Bank withdrawals need a separate Owner decision on Bridge/KYC configuration and a bank-account UI/API.
