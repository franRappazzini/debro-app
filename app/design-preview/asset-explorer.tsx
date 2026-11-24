"use client";

import { useRef, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import { selectDemoAssets, sectorLabels, type SectorFilter, type SortDirection } from "./demo-assets.mts";


export default function AssetExplorer() {
  const { t, currency, number, plural } = getI18n();
  const [query, setQuery] = useState("");
  const [sector, setSector] = useState<SectorFilter>("all");
  const [direction, setDirection] = useState<SortDirection>("ascending");
  const searchRef = useRef<HTMLInputElement>(null);
  const assets = selectDemoAssets(query, sector, direction);
  const filters = [
    { value: "all", label: "preview.filter.all" },
    { value: "technology", label: "preview.sector.technology" },
    { value: "healthcare", label: "preview.sector.healthcare" },
  ] as const;
  const formatChange = (change: number) => number(change, { style: "percent", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <section id="assets" aria-labelledby="collection-title" className="preview-collection">
      <div className="preview-collectionHeading">
        <div><h2 id="collection-title">{t("preview.collection.title")}</h2><p>{t("preview.collection.description")}</p></div>
        <div className="preview-search">
          <svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.5" cy="8.5" r="5.5" /><path d="m12.5 12.5 4 4" /></svg>
          <label className="sr-only" htmlFor="asset-search">{t("preview.search.label")}</label>
          <input ref={searchRef} id="asset-search" type="search" autoComplete="off" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("preview.search.placeholder")} />
          {query && <button type="button" onClick={() => { setQuery(""); searchRef.current?.focus(); }} aria-label={t("preview.search.clear")}><span aria-hidden="true">×</span></button>}
        </div>
      </div>
      <div className="preview-filters" role="group" aria-label={t("preview.filter.label")}>
        {filters.map((filter) => <button key={filter.value} type="button" aria-pressed={sector === filter.value} onClick={() => setSector(filter.value)}>{t(filter.label)}</button>)}
      </div>
      <table className="preview-assetTable">
        <caption className="sr-only">{t("preview.table.caption")}</caption>
        <thead><tr>
          <th scope="col" aria-sort={direction} className="preview-assetColumn">
            <button type="button" className="preview-sortButton" onClick={() => setDirection(direction === "ascending" ? "descending" : "ascending")} aria-label={t(direction === "ascending" ? "preview.table.sortDescending" : "preview.table.sortAscending")}>
              {t("preview.table.asset")}<span aria-hidden="true">{direction === "ascending" ? "↑" : "↓"}</span>
            </button>
          </th>
          <th scope="col" className="preview-desktopOnly">{t("preview.table.sector")}</th>
          <th scope="col" className="preview-numeric"><span className="preview-desktopOnly">{t("preview.table.price")}</span><span className="preview-mobileOnly">{t("preview.table.mobilePrice")}</span></th>
          <th scope="col" className="preview-numeric preview-desktopOnly">{t("preview.table.change")}</th>
        </tr></thead>
        <tbody>
          {assets.map((asset) => <tr key={asset.id}>
            <th scope="row"><div className="preview-assetIdentity">
              <span className={`preview-assetInitials preview-${asset.sector}`} aria-hidden="true">{t(asset.initials)}</span>
              <span className="preview-assetName">{t(asset.name)}<span className="preview-assetSymbol">{t(asset.symbol)}<span className="preview-mobileSector"> {t(sectorLabels[asset.sector])}</span></span></span>
            </div></th>
            <td className="preview-desktopOnly">{t(sectorLabels[asset.sector])}</td>
            <td className="preview-numeric"><span className="preview-price">{currency(asset.price)}</span><span className={`preview-mobileChange ${asset.change >= 0 ? "preview-positive" : "preview-negative"}`}><span className="sr-only">{t("preview.table.change")} </span>{formatChange(asset.change)}</span></td>
            <td className="preview-numeric preview-desktopOnly"><span className={asset.change >= 0 ? "preview-positive" : "preview-negative"}>{formatChange(asset.change)}</span></td>
          </tr>)}
        </tbody>
      </table>
      {assets.length === 0 && <div className="preview-empty">
        <h3>{t("preview.empty.title")}</h3><p>{t("preview.empty.description")}</p>
        <button type="button" className="preview-secondaryButton" onClick={() => { setQuery(""); setSector("all"); searchRef.current?.focus(); }}>{t("preview.empty.reset")}</button>
      </div>}
      <div className="preview-tableFooter"><p role="status" aria-live="polite" aria-atomic="true">{plural("preview.results", assets.length)}</p><p>{t("preview.values")}</p></div>
    </section>
  );
}
