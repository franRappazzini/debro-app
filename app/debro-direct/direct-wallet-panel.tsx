"use client";

import { useState } from "react";
import { usePrivy } from "@privy-io/react-auth";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { shortenAddress } from "@/lib/debro-direct/view.mts";
import { useDirectWallet } from "@/lib/debro-direct/wallet/privy-adapter";
import type { DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";
import { DirectOrderBook, DirectTradingPanel } from "./direct-trading-panel";
import DemoMarketLayout from "./demo-market-layout";
import TradingActivity from "./trading-activity";

const { t } = getI18n();

export default function DirectWalletPanel({ initial, loading }: { initial: DirectSnapshotDTO | null; loading?: boolean }) {
  if (loading || !process.env.NEXT_PUBLIC_PRIVY_APP_ID) return <ReadOnlyMarket initial={initial} loading={loading}
    walletStatus={<p role="status" className="direct-note">{t(loading ? "auth.resolving" : "direct.unavailable")}</p>} />;
  return <LiveWalletPanel initial={initial} />;
}

function ReadOnlyMarket({ initial, loading, walletStatus }: {
  initial: DirectSnapshotDTO | null;
  loading?: boolean;
  walletStatus: React.ReactNode;
}) {
  const message = <p className="direct-note">{t("demo.connectForActivity")}</p>;
  return <><DemoMarketLayout snapshot={initial}
    book={<DirectOrderBook orders={initial?.orders ?? null} market={initial?.market} loading={loading} />}
    ticket={<>
      <section className="direct-card direct-wallet"><h2>{t("demo.wallet")}</h2>{walletStatus}</section>
      <section className="direct-card"><h2>{t("direct.section.placeOrder")}</h2>
        <p className="direct-note">{t("demo.connectToTrade")}</p>
        <Link className="direct-fundsLink" href="/demo-tokens">{t("demo.getFunds")}</Link>
      </section>
    </>} />
    <TradingActivity open={message} history={message} balances={message} />
  </>;
}

function LiveWalletPanel({ initial }: { initial: DirectSnapshotDTO | null }) {
  const { user, login } = usePrivy();
  const wallet = useDirectWallet();
  const selected = wallet.ready && wallet.authenticated && user?.id ? wallet.selected : null;
  if (selected) {
    const key = user?.id + ":" + selected.address;
    return <DirectTradingPanel key={key} wallet={selected} sign={wallet.sign} initial={initial} walletStatus={locked =>
      <SelectedWallet key={key} address={selected.address} wallets={wallet.wallets} select={wallet.select} locked={locked} />
    } />;
  }
  return <ReadOnlyMarket initial={initial} walletStatus={
    wallet.availability === "loading" || wallet.availability === "creating"
      ? <p className="direct-note" role="status">{t(wallet.availability === "creating" ? "direct.wallet.creating" : "auth.resolving")}</p>
      : wallet.availability === "unavailable" ? <>
        <p className="direct-note" role="alert">{t("direct.wallet.initializationFailed")}</p>
        <button className="direct-button" type="button" onClick={wallet.retry}>{t("direct.progress.retry")}</button>
        <button className="direct-linkButton" type="button" onClick={wallet.connect}>{t("demo.connectWallet")}</button>
      </> :
      <button className="direct-button" type="button" onClick={wallet.authenticated ? wallet.connect : login}>
        {t(wallet.authenticated ? "demo.connectWallet" : "direct.trade.signIn")}
      </button>
  } />;
}

function SelectedWallet({ address, wallets, select, locked }: {
  address: string;
  wallets: readonly { address: string }[];
  select: (address: string) => void;
  locked: boolean;
}) {
  const [feedback, setFeedback] = useState<"copied" | "error" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setFeedback("copied");
    } catch {
      setFeedback("error");
    }
  }

  return <section className="direct-card direct-wallet" aria-labelledby="direct-wallet-title">
    <div className="direct-walletHeading"><h2 id="direct-wallet-title">{t("demo.wallet")}</h2><span className="broker-secondary">{t("demo.network")}</span></div>
    <div className="direct-walletControls">
      {wallets.length > 1
        ? <select aria-label={t("demo.switchWallet")} value={address} disabled={locked} onChange={event => select(event.target.value)}>
          {wallets.map(candidate => <option key={candidate.address} value={candidate.address}>{shortenAddress(candidate.address, 6, 6)}</option>)}
        </select>
        : <strong title={address}>{shortenAddress(address, 6, 6)}</strong>}
      <button className="direct-linkButton" type="button" onClick={() => void copy()}>{t("direct.copyAddress")}</button>
    </div>
    <p className="direct-note" role="status">{t(feedback === "copied" ? "direct.copied" : feedback === "error" ? "direct.copyFailed" : "direct.wallet.selected")}</p>
  </section>;
}
