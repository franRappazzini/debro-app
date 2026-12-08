# Privy native Solana funding — implementation evidence

Issue: #195. Installed SDK: `@privy-io/react-auth` 3.52.1. No protected Preview session, Privy Dashboard access or real payment was used in this work.

## Supported API and actual behavior

The implementation keeps the installed `useFundWallet` hook from `@privy-io/react-auth/solana`. It is documented as legacy, but it is the supported installed API that opens Privy's native Solana funding modal. The newer `useAddFunds` interface is explicitly experimental and its crypto destination model routes through a deposit-account/bridge flow, which issue #195 excludes without separate approval.

Source inspection of the installed package establishes:

- `useFundWallet().fundWallet({ address, options })` sets the native modal data and opens `FundingMethodSelectionScreen`.
- Omitting `defaultFundingMethod` renders the method chooser. The modal does not force a manual-only screen.
- `Receive funds` (manual) is always rendered. `Pay with card`, `Transfer from an exchange` and `Transfer from wallet` appear only when the isolated Privy app's funding configuration enables a supported provider for the configured chain/asset.
- `SolanaFundingConfig.asset` is optional. When omitted, Privy uses the app's configured default recommended currency. The native manual screen displays that single configured asset, not a DeBro asset picker.
- The public `onUserExited` event fires when the flow closes from a Privy funding screen and provides the address, Solana chain, funding method and provider-reported balance. The installed SDK awaits a wallet balance read before emitting it, and the close path can set modal visibility around the callback; some internal provider screens do not emit it at all. The app therefore keeps the launch latched for a bounded 5-second grace window, ignores callbacks whose address and chain do not match the active launch, and releases the latch after the window if no event arrives. It is not proof of deposit or settlement.
- The implementation previously forced `defaultFundingMethod: "manual"` only for the Devnet localhost test preview. That remains for Devnet isolation; Mainnet now uses `{ chain: "solana:mainnet" }` with no forced method or asset.

## Implementation mapping

- `app/broker/wallet-session.tsx` opens the same native flow from both existing Deposit actions: the funds panel and the account menu.
- Before Mainnet launch, the app performs a fresh server association request, then requires the protected Mainnet network, the current session scope, a non-expired session, fresh association evidence and the exact selected wallet in the verified association. Duplicate launches are blocked while a launch is in flight or the modal is active, with a modal-close latch release, and async wallet/session changes abort the launch.
- The native call uses the exact selected address and explicit `solana:mainnet`; it does not require a positive or fresh balance. The asynchronous server association recheck is guarded by a mounted ref, so unmounting during the recheck cannot open the modal, set error state or refresh afterward.
- On exit, one bounded wallet-scoped portfolio refresh runs only when the launch still matches the active session and wallet, the chain is the expected Solana network and, on Mainnet, protected funding evidence is present. Exit, cancellation and errors never display payment success. Delayed receipt remains pending until verified RPC evidence updates the portfolio.
- `app/broker/deposit-dialog.tsx`, its render/state, dialog CSS and dialog-only i18n were removed.

## Automated verification

- Focused funding, association, render and latch tests: 37 passed.
- Full `npm test`: 475 passed, 16 skipped, 0 failed.
- `npm run lint`: passed.
- `npx tsc --noEmit`: passed.

The regression tests cover native Mainnet invocation without `defaultFundingMethod`, the explicit Mainnet chain, both-entry-point sharing, server recheck failures, removed association, expired session/scope/network mismatch, stale exit completion, rapid repeated clicks, modal-close latch release, an already-open modal and one refresh per valid exit. They also cover a late exit callback for another wallet, a late exit from the active launch during the grace window, grace-window release without an exit event, a no-method exit, the five-second timer, modal-reopen timer cancellation, unmount timer cleanup, a late exit after unmount, and unmounting during a resolved or rejected association recheck without launching or setting error state.

## Owner-only acceptance and configuration

The following cannot be established from the repository alone and remain protected Preview acceptance steps:

- Open both Deposit entry points for a selected verified Mainnet wallet and record the methods Privy actually presents, plus any expected method that is unavailable.
- Confirm the asset the native manual screen presents and whether the isolated Privy app's default recommended currency is the intended Mainnet funding asset. Additional methods or assets require Owner-only dashboard configuration; the application does not change account-wide provider settings.
- Verify the native modal on desktop and mobile without executing a real payment.
- Confirm stale session/wallet changes cannot open or refresh another wallet and that modal exit does not imply payment success.

No method or asset availability is claimed beyond what the isolated Privy app actually enables.
