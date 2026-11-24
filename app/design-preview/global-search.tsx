"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { searchBrokerAssets } from "./broker-data.mts";
import AssetIdentity from "./asset-identity";
import Icon from "./icons";

export default function GlobalSearch() {
  const { t, plural } = getI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const results = searchBrokerAssets(query);
  function restoreFocus() { document.body.style.overflow = ""; trigger.current?.focus(); }
  function close() { dialog.current?.close(); restoreFocus(); }
  return <>
    <button ref={trigger} className="broker-searchTrigger" aria-label={t("broker.search")} aria-haspopup="dialog" onClick={() => {
      setQuery(""); dialog.current?.showModal(); document.body.style.overflow = "hidden"; input.current?.focus();
    }}><Icon name="search" /><span>{t("broker.search.placeholder")}</span></button>
    <dialog ref={dialog} className="broker-searchDialog" onClose={restoreFocus} aria-labelledby="global-search-title" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key === "Tab") {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input, a[href]")];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }} onClick={event => { const bounds = event.currentTarget.getBoundingClientRect(); if (event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) close(); }}>
      <div className="broker-dialogHeading"><h2 id="global-search-title">{t("broker.search")}</h2><button className="broker-iconButton" onClick={close} aria-label={t("broker.search.close")}><span aria-hidden="true">×</span></button></div>
      <div className="broker-searchField"><Icon name="search" /><label className="sr-only" htmlFor="global-asset-search">{t("broker.search")}</label><input ref={input} id="global-asset-search" type="search" autoComplete="off" placeholder={t("broker.search.placeholder")} value={query} onChange={event => setQuery(event.target.value)} /></div>
      <div className="broker-searchResults">
        {query.trim() && <p className="sr-only" role="status">{plural("broker.search.results", results.length)}</p>}
        {results.map(asset => <Link className="broker-searchResult" key={asset.id} href={`/design-preview/assets/${asset.id}`} onClick={close}><AssetIdentity asset={asset} /><span className="broker-secondary">{t("broker.underlying")} {asset.underlying} · {asset.exchange}</span></Link>)}
        {query.trim() && !results.length && <p className="broker-noResults" role="status">{t("broker.search.none")}</p>}
      </div>
    </dialog>
  </>;
}
