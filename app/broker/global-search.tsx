"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { getI18n } from "@/lib/i18n/index.mts";
import { useMarketData } from "./market-query";
import { marketView, researchHref, searchMarket } from "./market-presentation.mts";
import AssetIdentity from "./asset-identity";
import Icon from "./icons";

function fitDialogToViewport(dialog: HTMLDialogElement | null) {
  if (!dialog?.open) return;
  dialog.style.setProperty("--broker-modal-height", `${window.visualViewport?.height ?? window.innerHeight}px`);
  dialog.style.setProperty("--broker-modal-offset", `${window.visualViewport?.offsetTop ?? 0}px`);
}
export default function GlobalSearch() {
  const { t, plural } = getI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const previousOverflow = useRef("");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const market=useMarketData(open);
  const status=(market.isError && !market.data) || !market.data || market.data.assets.every(a=>a.availability==="unavailable") ? "error" : market.data.assets.some(a=>a.freshness==="stale") ? "stale" : "fresh";
  const results=searchMarket(query, market.data?.assets??[]).map(marketView);
  useEffect(() => {
    const element = dialog.current;
    const viewport = window.visualViewport;
    const resize = () => fitDialogToViewport(element);
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    window.addEventListener("resize", resize);
    return () => {
      viewport?.removeEventListener("resize", resize);
      viewport?.removeEventListener("scroll", resize);
      window.removeEventListener("resize", resize);
      if (element?.open) document.body.style.overflow = previousOverflow.current;
    };
  }, []);
  function restoreFocus() {
    if (dialog.current?.open) return;
    setOpen(false);
    document.body.style.overflow = previousOverflow.current;
    trigger.current?.focus();
  }
  function close() { dialog.current?.close(); restoreFocus(); }
  return <>
    <button ref={trigger} className="broker-searchTrigger" aria-label={t("broker.search")} aria-haspopup="dialog" onClick={() => {
      setOpen(true); setQuery(""); previousOverflow.current = document.body.style.overflow; dialog.current?.showModal(); document.body.style.overflow = "hidden"; fitDialogToViewport(dialog.current); input.current?.focus();
    }}><Icon name="search" /><span>{t("broker.search.placeholder")}</span></button>
    <dialog ref={dialog} className="broker-modal broker-searchDialog" onClose={restoreFocus} aria-labelledby="global-search-title" onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); close(); }
      if (event.key === "Tab") {
        const controls = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input, a[href]")];
        const first = controls[0], last = controls.at(-1);
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
      }
    }} onClick={event => { const bounds = event.currentTarget.getBoundingClientRect(); if (event.target === event.currentTarget && (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom)) close(); }}>
      <div className="broker-dialogHeading"><h2 id="global-search-title">{t("broker.search")}</h2><button className="broker-iconButton" onClick={close} aria-label={t("broker.search.close")}><span aria-hidden="true">×</span></button></div>
      <div className="broker-searchField"><Icon name="search" /><label className="sr-only" htmlFor="global-asset-search">{t("broker.search")}</label><input ref={input} id="global-asset-search" type="search" autoComplete="off" placeholder={t("broker.search.inputPlaceholder")} value={query} onChange={event => setQuery(event.target.value)} /></div>
      <p className="broker-secondary" role="status">{t(process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" ? "market.contextCanary" : "market.context")} {status === "stale" ? t("market.stale") : status === "error" && !market.isPending ? t("discover.unavailable.title") : ""}</p>
      <div className="broker-searchResults">
        {query.trim() && results.length > 0 && <p className="sr-only" role="status">{plural("broker.search.results", results.length)}</p>}
        {results.map(asset => <Link className="broker-searchResult" key={asset.id} href={researchHref(asset.id)} onClick={close}><AssetIdentity asset={asset} /></Link>)}
        {status !== "error" && query.trim() && !results.length && <p className="broker-noResults" role="status">{t("broker.search.none")}</p>}
      </div>
    </dialog>
  </>;
}
