"use client";

import { useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import { getI18n } from "@/lib/i18n/index.mts";
import { shortenAddress } from "@/lib/debro-direct/view.mts";
import { useDirectSolanaWallet } from "@/lib/debro-direct/wallet/privy-adapter";
import type { DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";
import { DirectOrderBook, DirectTradingPanel } from "./direct-trading-panel";

export default function DirectWalletPanel({ initial }: { initial: DirectSnapshotDTO | null }) {
  const { t } = getI18n();
  if (!process.env.NEXT_PUBLIC_PRIVY_APP_ID) return <>
    <DirectOrderBook orders={initial?.orders ?? null} />
    <section className="direct-card" aria-labelledby="direct-wallet-title">
      <h2 id="direct-wallet-title">{t("direct.section.wallet")}</h2>
      <p className="direct-status">{t("direct.unavailable")}</p>
    </section>
  </>;
  return <LiveWalletPanel initial={initial} />;
}

function LiveWalletPanel({ initial }: { initial: DirectSnapshotDTO | null }) {
  const { t } = getI18n();
  const { user, login } = usePrivy();
  const wallet = useDirectSolanaWallet();
  const address = wallet.ready && wallet.authenticated && user?.id ? wallet.selected?.address ?? null : null;
  const [selectionVersion, setSelectionVersion] = useState(0);
  return <>
    <section className="direct-card" aria-labelledby="direct-wallet-title">
      <h2 id="direct-wallet-title">{t("direct.section.wallet")}</h2>
      {!wallet.ready
        ? <p className="direct-status">{t("auth.resolving")}</p>
        : !wallet.authenticated
          ? <>
            <p className="direct-status">{t("direct.trade.authRequired")}</p>
            <button className="direct-button" type="button" onClick={() => login()}>{t("direct.trade.signIn")}</button>
          </>
        : !wallet.wallets.length
          ? <>
            <p className="direct-status">{t("direct.wallet.none")}</p>
            <button className="direct-button" type="button" onClick={wallet.connect}>{t("direct.wallet.connect")}</button>
          </>
          : <ul className="direct-list direct-wallets">
            {wallet.wallets.map(candidate => <li key={candidate.address}>
              <span title={candidate.address}>{shortenAddress(candidate.address, 6, 6)} · {candidate.source}</span>
              {candidate.address === address
                ? <strong>{t("direct.wallet.selected")}</strong>
                : <button className="direct-button direct-buttonSecondary" type="button" onClick={() => {
                  wallet.select(candidate.address);
                  setSelectionVersion(version => version + 1);
                }}>{t("direct.wallet.select")}</button>}
            </li>)}
          </ul>}
    </section>
    {address && wallet.selected
      ? <DirectTradingPanel key={user?.id + ":" + address + ":" + selectionVersion} wallet={wallet.selected} sign={wallet.sign} initial={initial} />
      : <DirectOrderBook orders={initial?.orders ?? null} />}
  </>;
}
