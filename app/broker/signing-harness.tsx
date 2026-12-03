"use client";

import { usePrivy } from "@privy-io/react-auth";
import { useSignTransaction, useWallets } from "@privy-io/react-auth/solana";
import { useState } from "react";
import Button from "@/components/ui/Button";
import { signApprovedPrivyTransaction } from "@/lib/transactions/privy-signing.mts";
import { getI18n } from "@/lib/i18n/index.mts";

export default function SigningHarness({ userId }: { userId: string }) {
  const { getAccessToken, user, authenticated } = usePrivy();
  const { wallets } = useWallets();
  const { signTransaction } = useSignTransaction();
  const { t } = getI18n();
  const [selected, setSelected] = useState("");
  const [profile, setProfile] = useState("two-empty");
  const [status, setStatus] = useState<"idle" | "working" | "verified" | "failed">("idle");
  const wallet = wallets.find(entry => entry.address === selected);
  const busy = status === "working";

  async function request(input: object) {
    const token = await getAccessToken();
    if (!token) throw new Error("session-unavailable");
    const response = await fetch("/api/trading/signing-harness", {
      method: "POST", cache: "no-store",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    if (!response.ok) throw new Error("compatibility-request-failed");
    return response.json();
  }

  async function run() {
    if (!wallet || !authenticated || user?.id !== userId || busy) return;
    setStatus("working");
    try {
      const packet = await request({ action: "prepare", wallet: wallet.address, profile });
      if (Date.now() >= packet.expiresAt) throw new Error("expired-compatibility-packet");
      const chain = "solana:mainnet";
      const signed = await signApprovedPrivyTransaction({
        authenticatedUserId: userId, verifiedAssociatedAddresses: [wallet.address], selectedAddress: wallet.address,
        wallet: { address: wallet.address, standardWallet: wallet.standardWallet,
          signTransaction: input => signTransaction({ ...input, wallet }) },
        chain, encodedTransaction: packet.transaction, expected: packet.expected,
        approval: { userId, wallet: wallet.address, chain, messageCommitment: packet.messageCommitment },
      });
      const { transaction, expiresAt, challenge } = packet;
      await request({ action: "verify", wallet: wallet.address, transaction, expiresAt, challenge,
        signedTransaction: btoa(String.fromCharCode(...signed)) });
      setStatus("verified");
    } catch {
      setStatus("failed");
    }
  }

  return <section>
    <h1>{t("signingHarness.title")}</h1>
    <p>{t("signingHarness.description")}</p>
    <label>{t("signingHarness.wallet")} <select value={selected} disabled={busy} onChange={event => setSelected(event.target.value)}>
      <option value="">{t("signingHarness.select")}</option>
      {wallets.map(entry => <option key={entry.address}>{entry.address}</option>)}
    </select></label>
    <label>{t("signingHarness.profile")} <select value={profile} disabled={busy} onChange={event => setProfile(event.target.value)}>
      <option value="two-empty">{t("signingHarness.twoEmpty")}</option>
      <option value="two-presigned">{t("signingHarness.twoPresigned")}</option>
      <option value="three-empty">{t("signingHarness.threeEmpty")}</option>
      <option value="three-presigned">{t("signingHarness.threePresigned")}</option>
    </select></label>
    <Button disabled={!wallet || !authenticated || user?.id !== userId || busy} onClick={() => void run()}>{t("signingHarness.sign")}</Button>
    {status !== "idle" && <p role="status">{t(`signingHarness.${status}`)}</p>}
  </section>;
}
