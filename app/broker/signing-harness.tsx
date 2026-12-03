"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useRef, useState } from "react";
import { Button, StateMessage, Surface } from "@/components/ui";
import { HarnessFailure, isCompatibilityProfile, runSigningHarness, type CompatibilityProfile, type HarnessResult } from "@/lib/transactions/privy-harness.mts";
import { getI18n } from "@/lib/i18n/index.mts";

export default function SigningHarness({ userId }: { userId: string }) {
  const { getAccessToken, user, authenticated } = usePrivy();
  const { wallets, ready } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { t } = getI18n();
  const [selected, setSelected] = useState("");
  const [profile, setProfile] = useState<CompatibilityProfile>("two-empty");
  const [result, setResult] = useState<HarnessResult | null>(null);
  const running = useRef(false);
  const embedded = wallets.filter(wallet => user?.linkedAccounts.some(account =>
    account.type === "wallet" && account.chainType === "solana" &&
    account.walletClientType === "privy" && account.address === wallet.address));
  const wallet = embedded.find(entry => entry.address === selected);
  const busy = result?.kind === "working";

  async function request(input: object): Promise<unknown> {
    const token = await getAccessToken();
    if (!token) throw new HarnessFailure("session");
    const response = await fetch("/api/trading/signing-harness", {
      method: "POST", cache: "no-store", signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (response.status === 401) throw new HarnessFailure("session");
    if (response.status === 404) throw new HarnessFailure("unavailable");
    if (response.status === 429) throw new HarnessFailure("rateLimited");
    if (!response.ok) throw new Error("harness-request-failed");
    return response.json();
  }

  async function run() {
    if (!wallet || !authenticated || user?.id !== userId || running.current) return;
    running.current = true;
    try {
      await runSigningHarness({ userId, profile, request, report: setResult,
        wallet: { address: wallet.address, standardWallet: wallet.standardWallet, signTransaction: async input => {
          // Only the explicitly approved synthetic diagnostic uses this option.
          // Expire the diagnostic if the SDK never settles. Reload before retrying.
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            return await Promise.race([
              signTransaction({ ...input, wallet, options: { uiOptions: { showWalletUIs: false } } }),
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new HarnessFailure("refresh")), 45_000);
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        } },
      });
    } finally {
      running.current = false;
    }
  }

  const reloadingRequired = result?.kind === "failed" && result.reason === "refresh";
  return <main id="main-content" tabIndex={-1} className="broker-main">
    <Surface as="section" padding="lg" className="signing-harness" aria-labelledby="signing-harness-title">
      <h1 id="signing-harness-title">{t("signingHarness.title")}</h1>
      <p className="broker-secondary">{t("signingHarness.description")}</p>
      <label>{t("signingHarness.wallet")} <select value={selected} disabled={busy} onChange={event => {
        setSelected(event.target.value);
        if (!reloadingRequired) setResult(null);
      }}>
        <option value="">{t("signingHarness.select")}</option>
        {embedded.map(entry => <option key={entry.address}>{entry.address}</option>)}
      </select></label>
      <label>{t("signingHarness.profile")} <select value={profile} disabled={busy} onChange={event => {
        if (isCompatibilityProfile(event.target.value)) setProfile(event.target.value);
        if (!reloadingRequired) setResult(null);
      }}>
        <option value="two-empty">{t("signingHarness.twoEmpty")}</option>
        <option value="two-presigned">{t("signingHarness.twoPresigned")}</option>
        <option value="three-empty">{t("signingHarness.threeEmpty")}</option>
        <option value="three-presigned">{t("signingHarness.threePresigned")}</option>
      </select></label>
      <Button disabled={!wallet || !authenticated || user?.id !== userId || busy || reloadingRequired} onClick={() => void run()}>{t("signingHarness.sign")}</Button>
      {ready && authenticated && embedded.length === 0 && <p role="status">{t("signingHarness.embeddedRequired")}</p>}
      {result?.kind === "working" && <p role="status">{t(`signingHarness.stage.${result.stage}`)}</p>}
      {result?.kind === "verified" && <p role="status">{t("signingHarness.verified")}</p>}
      {result?.kind === "failed" && <StateMessage kind="error" title={t(`signingHarness.stage.${result.stage}`)}
        description={t(result.reason ? `signingHarness.reason.${result.reason}` : `signingHarness.failure.${result.stage}`)} />}
    </Surface>
  </main>;
}
