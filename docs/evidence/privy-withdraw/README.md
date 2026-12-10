# Privy Solana transfers — verified capability matrix

Issue: [#190](https://github.com/franRappazzini/debro-app/issues/190). Verified 2026-12-10 against the installed
dependencies and the official Privy documentation (Privy Docs MCP, `https://docs.privy.io`).

## Installed contracts

- `@privy-io/react-auth@3.52.1` (`package-lock.json`)
- `@privy-io/node@0.42.0`
- `@privy-io/api-types@0.28.0` (transitive)

The latest published `@privy-io/react-auth@3.53.0` was also unpacked and inspected: it adds no transfer,
withdraw, off-ramp or payout modal. Its Solana exports remain the funding hooks plus `useTransfer` (a wallet
action request and signing flow). Exports inspected in `node_modules/@privy-io/react-auth/dist/dts/`:

| Export | Kind | Solana withdrawal relevance |
| --- | --- | --- |
| `useTransfer().transfer(walletId, params)` | Wallet action request API | Sends tokens from an embedded wallet to a destination address after the user signs with their Privy signer. Returns a pending `TransferActionResponse`; not a modal. |
| `useWalletActions().getAction(walletId, actionId)` | Wallet action status | Reads the provider action status (`pending`, `succeeded`, `failed`, `rejected`). |
| `useFundWallet()`, `useAddFunds()`, `useDepositFunds()`, `useDepositAddress()` | Funding (inbound) | Deposit/onramp only; cannot withdraw. |
| `useEarn().withdraw()` | Earn vault withdrawal | Withdraws from a configured yield vault, not a general wallet withdrawal. |
| `useFiatOnramp()` | Fiat onramp | Inbound fiat only. |

There is no withdraw, off-ramp, payout or send-funds modal hook in the installed React SDK. The React SDK's
documented Solana funding UI is `useFundWallet`/`useAddFunds`/`useDepositFunds` (inbound). Fiat payouts are a
server-side API (`privy.wallets().payout().fiat().create()` / `POST /v1/wallets/{wallet_id}/payout/fiat`), not a
modal.

Official documentation used:

- https://docs.privy.io/wallets/actions/transfer/overview
- https://docs.privy.io/wallets/actions/transfer/usage
- https://docs.privy.io/wallets/actions/overview (wallet action APIs, lifecycle, authorization signatures)
- https://docs.privy.io/financial-flows/payouts/overview
- https://docs.privy.io/financial-flows/transfers/fiat-payouts/overview
- https://docs.privy.io/financial-flows/transfers/fiat-payouts/setup
- https://docs.privy.io/financial-flows/transfers/fiat-payouts/execute-payout
- https://docs.privy.io/wallets/funding/consumer-onramp-modal/overview

## Capability matrix

| Flow | Provider surface | Native modal? | Source wallet | Network | Assets | Status in DeBro |
| --- | --- | --- | --- | --- | --- | --- |
| Crypto transfer to a Solana address | `useTransfer` wallet action + Privy signing UI | No (also absent in 3.53.0); the request is provider-executed and user-signed, the form is DeBro's | Embedded Solana wallet owned by the authenticated user | `solana` (Mainnet in the Mainnet Preview) | Native SOL, USDC, custom SPL mint via `asset_address` | Implemented for the verified subset (legacy SPL, unscaled). |
| Fiat payout to a bank account | Node SDK/REST `payout/fiat` + Bridge | No | Privy wallet with a verified KYC/KYB entity | `solana` source is listed for `ousd`, `usdc`, `usdt`, `usdb`, `eurc` | Bank account registered through the API | Deferred by the Owner until after the hackathon; requires authorized Bridge server-side configuration, entity verification and a bank-account flow. Not shown in the transfer UI. |
| xStock / Token-2022 withdrawals | `useTransfer` with `asset_address` | No | Embedded Solana wallet | `solana` | Token-2022 mints, possibly Scaled UI Amount | Not exposed: `useTransfer` takes standard-unit amounts, and the verified portfolio evidence cannot prove raw-atom semantics for Token-2022 mints (scaled UI multiplier, hooks, delegates). |

## Implementation contract

- Entry points: "Transfer funds" beside "Deposit funds" in the wallet funds panel and the account menu.
- Launch requires a fresh server-verified Mainnet association (`/api/portfolio?view=association`), the selected
  embedded wallet, and the Owner-enabled capability (`DEBRO_CANARY_WITHDRAW_ENABLED=true`, retained name; it
  enables crypto transfers only, never fiat payouts). The capability is disabled by default. It is an
  activation flag, independent of the legacy audit attestation used for funding, and it is not evidence that
  the current Privy-only Preview is Vercel-protected.
- Before launch, one preflight (`/api/trading/transfer-capacity?wallet=…`) re-verifies the Privy session and wallet
  association and refuses to start while the wallet has an unresolved DeBro reservation.
- The form collects only the parameters the transfer action requires: asset, exact amount and Solana recipient.
  Privy owns signing, submission, fee handling and the wallet action lifecycle. DeBro has no review screen,
  no transaction construction, no ledger and no status polling.
- Immediately before invoking Privy, the app re-verifies the session and association, re-reads the verified
  available balance for the exact asset and re-checks trading reservations. This is advisory: a reservation or
  provider action can still interleave afterwards, and DeBro cannot globally lock a direct external wallet action.
- The transfer request is exact: same-chain `solana`, exact decimal amount for the asset's verified decimals,
  exact destination, a stable UUID nonce and a `reference_id`.
- Attempt identity is kept in tab-scoped `sessionStorage` keyed by wallet. On reopen, a stored attempt is
  reconciled through the provider action status or the action list (matched by `reference_id`). An unresolved
  attempt is never resubmitted or discarded because the list has no matching entry: status reconciliation is the
  only offered action, and a new transfer is permitted only after the provider reports a terminal outcome. A
  provider-reported cancellation is treated as a definitive rejection, but only when an action-list read
  confirms no matching action (otherwise the identity is kept). No blind auto-resubmit and no polling loop.
- The dialog shows the provider action id/status and never treats it as DeBro settlement. Exit refreshes the
  launched wallet's portfolio once through the existing verified wallet-scoped query and invalidates the
  wallet-scoped P&L query, so no stale performance evidence survives a transfer.

## Configuration requirements and limits

- The selected wallet must be a Privy embedded Solana wallet owned by the authenticated user
  (`walletClientType` `privy` or `privy-v2`, a server wallet id and `userCanSign`). External wallets have no user signer for this
  action and are not offered.
- Custom SPL assets must be configured in the Privy Dashboard asset watchlist; eligibility is enforced by the
  provider and surfaced as a provider error, not promised by DeBro.
- Gas is paid by the wallet's own native balance. DeBro configures no app-pays gas sponsorship, fee sponsorship,
  developer fee or commission for this flow.
- The unresolved-reservation preflight is advisory, not atomic with the provider's signing: a new DeBro trade
  reservation or a pending provider transfer could still interleave after the check, and a provider transfer
  pending from an earlier session is invisible to the journal (there is deliberately no parallel transfer
  ledger). This residual is documented for Owner activation review rather than presented as a guarantee.
- Privy documents `reference_id` as a correlation identifier and `nonce` as replay protection for a signed
  wallet action request; neither is documented as an idempotency key for a new transfer call. The app therefore
  never resubmits an unresolved attempt: it keeps the identity and only reconciles status. If the provider
  never surfaces the action, the attempt stays blocked in that tab until the provider resolves it. This residual
  is recorded for Owner acceptance before activation.
- Balances are accepted only from a fresh (not retained/stale) portfolio snapshot. Per-token amounts aggregate
  token accounts, so a frozen account can still be included in the displayed available amount; the provider or
  chain rejects it and DeBro does not separately inspect frozen state here.
- Fiat payouts additionally require a verified KYC/KYB entity, a Bridge API key with server-side flows enabled, and
  a registered bank account. None of that is configured or authorized here.
- Bank payouts are waitlisted/provider-dependent for some rails (for example FedNow) and regions follow the
  provider's KYC and destination rules.

## Owner-only next steps

- Enable `DEBRO_CANARY_WITHDRAW_ENABLED=true` (crypto transfers only) in the isolated Mainnet Preview after
  reviewing the implementation.
- Live acceptance with real funds remains a user-authorized Owner action; agents never sign or move Mainnet funds.
- Bank withdrawals need a separate Owner decision on Bridge/KYC configuration and a bank-account UI/API.
- Token-2022/xStock withdrawals need a provider contract that makes scaled UI amount semantics explicit before
  they can be exposed.
