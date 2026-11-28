"use client";

import { useEffect } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { getI18n } from "@/lib/i18n/index.mts";
import { useDirectWallet } from "@/lib/debro-direct/wallet/privy-adapter";
import { demoAssetsView, type DemoAssetBalance, type DemoAssetId } from "@/lib/debro-direct/demo-assets.mts";
import { DEMO_ASSETS_CHANGED, demoAssetsOptions } from "@/lib/data/demo-assets.mts";
import type { en } from "@/lib/i18n/catalogs/en.mts";
import Icon from "./icons";

type TextKey = {
  [K in keyof typeof en]: (typeof en)[K] extends string ? K : never;
}[keyof typeof en];

const labelKeys = {
  dSTOCK: "demo.assets.dstock",
  dUSDC: "demo.assets.dusdc",
  sol: "demo.assets.sol",
} as const satisfies Readonly<Record<DemoAssetId, TextKey>>;

const symbolFor: Readonly<Record<DemoAssetId, string>> = {
  dSTOCK: "dSTOCK",
  dUSDC: "dUSDC",
  sol: "SOL",
};

/**
 * Available DeBro Demo balances for the selected Solana wallet.
 *
 * A single compact variant is used on Home and an expanded one on Portfolio.
 * Both read the same wallet-scoped query, so balances never leak between
 * wallets and neither page polls RPC directly.
 */
export default function DemoAssets({ variant }: { variant: "compact" | "full" }) {
  const { t, date } = getI18n();
  const wallet = useDirectWallet();
  const address = wallet.authenticated ? wallet.selected?.address ?? null : null;
  const preparing = wallet.availability === "loading" || wallet.availability === "creating";
  const query = useQuery({
    ...demoAssetsOptions(address ?? ""),
    enabled: address !== null,
  });
  const { refetch } = query;

  // A confirmed claim or finalized trade for this exact wallet refreshes the
  // visible balances immediately. Other wallets' events are ignored.
  useEffect(() => {
    if (!address) return;
    const onChange = (event: Event) => {
      if ((event as CustomEvent<string>).detail === address) void refetch();
    };
    window.addEventListener(DEMO_ASSETS_CHANGED, onChange);
    return () => window.removeEventListener(DEMO_ASSETS_CHANGED, onChange);
  }, [address, refetch]);

  const view = demoAssetsView({
    wallet: address,
    authenticated: wallet.authenticated,
    snapshot: query.data ?? null,
    // A failed fetch over preserved data is stale, not empty.
    failed: query.isError,
    refreshing: query.isFetching,
  });

  const heading = <h2>{t("demo.assets.title")}</h2>;
  const refresh = variant === "full"
    ? <button className="broker-refresh" type="button" disabled={!address || query.isFetching}
      aria-busy={query.isFetching} onClick={() => { void query.refetch(); }}>
      <Icon name="refresh" /><span>{t("demo.assets.refresh")}</span>
    </button>
    : undefined;

  const content = () => {
    if (preparing && !address) {
      return <p className="broker-secondary" role="status" aria-busy="true">{t("demo.assets.connecting")}</p>;
    }
    if (view.state === "no-wallet") {
      return <p className="broker-secondary">{t("demo.assets.noWallet")}</p>;
    }
    if (view.state === "loading" && !view.settled) {
      return <p className="broker-secondary" role="status" aria-busy="true">{t("demo.assets.loading")}</p>;
    }
    if (view.state === "error" && !view.settled) {
      return <div className="broker-homeEmpty">
        <h3>{t("demo.assets.errorTitle")}</h3>
        <p className="broker-secondary">{t("demo.assets.errorDescription")}</p>
        <button className="broker-refresh" type="button" disabled={query.isFetching}
          aria-busy={query.isFetching} onClick={() => { void query.refetch(); }}>
          <Icon name="refresh" /><span>{t("demo.assets.refresh")}</span>
        </button>
      </div>;
    }
    if (view.state === "empty") {
      return <div className="broker-homeEmpty">
        <h3>{t("demo.assets.emptyTitle")}</h3>
        <p className="broker-secondary">{t("demo.assets.emptyDescription")}</p>
        <Link className="broker-explore" href="/demo-tokens">{t("demo.getFunds")} <span aria-hidden="true">→</span></Link>
      </div>;
    }
    return <>
      {view.state === "stale" && <p className="broker-secondary" role="status">{t("demo.assets.stale")}</p>}
      <ul className="demo-assets-list">{view.balances.map((entry) => <DemoAssetRow key={entry.id} entry={entry} />)}</ul>
      <p className="broker-secondary demo-assets-note">{t("demo.assets.walletScope")}
        {query.dataUpdatedAt > 0 && <> · {t("broker.catalog.checked")}: {date(new Date(query.dataUpdatedAt), { dateStyle: "short", timeStyle: "short" })}</>}
      </p>
    </>;
  };

  return <section className={`demo-assets demo-assets-${variant}`} aria-label={t("demo.assets.title")}>
    <div className="broker-sectionHeading">
      {heading}
      {variant === "compact"
        ? <Link href="/assets/debro-demo">{t("demo.assets.viewAll")} <span aria-hidden="true">↗</span></Link>
        : refresh}
    </div>
    {variant === "full" && <p className="broker-secondary demo-assets-description">{t("demo.assets.description")}</p>}
    {content()}
  </section>;
}

function DemoAssetRow({ entry }: { entry: DemoAssetBalance }) {
  const { t } = getI18n();
  return <li className="demo-assets-row">
    <span className="demo-assets-identity">
      <span className="demo-assets-symbol" aria-hidden="true">{symbolFor[entry.id]}</span>
      <span>{t(labelKeys[entry.id])}</span>
    </span>
    <span className="demo-assets-amount">
      <strong>{entry.available ?? "—"}</strong>
      {entry.available !== null && <span className="broker-secondary"> {t("demo.assets.available")}</span>}
    </span>
  </li>;
}
