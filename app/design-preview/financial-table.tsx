"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import DemoMarketIdentity from "./demo-market-identity";
import { demoMarketPath } from "./demo-market.mts";
import AssetIdentity from "./asset-identity";
import { exactQuantity } from "@/lib/portfolio/view.mts";
import { type FinancialRow, type SortKey, type SortState, toggleSort } from "./table-data.mts";
const columns = {
  asset: "broker.table.asset", type: "broker.table.type", market: "broker.table.market",
  price: "broker.table.price", change: "broker.table.change", quantity: "broker.table.quantity", value: "broker.table.value",
} as const;
export default function FinancialTable({ rows, mode, sort, onSort }: {
  rows: readonly FinancialRow[]; mode: "discover" | "portfolio"; sort: SortState; onSort: (sort: SortState) => void;
}) {
  const { t, currency, number } = getI18n();
  const router = useRouter();
  const keys: SortKey[] = mode === "discover" ? ["asset", "type", "market", "price", "change"] : ["asset", "quantity", "price", "change", "value"];
  const unavailable = <span className="broker-secondary" aria-label={t("broker.table.unavailable")}>—</span>;
  function cell(row: FinancialRow, key: SortKey) {
    switch (key) {
      case "asset": return <Link href={`/assets/${row.asset.id}`}><AssetIdentity asset={row.asset} /></Link>;
      case "type": return row.asset.type ? t(`broker.type.${row.asset.type}`) : unavailable;
      case "market": return row.asset.exchange ?? unavailable;
      case "price": return row.asset.priceUsd === null ? unavailable : <span className="broker-priceCell">{currency(row.asset.priceUsd)}{row.priceNote && <span className="broker-secondary broker-priceNote">{row.priceNote}</span>}</span>;
      case "quantity": return row.quantity == null ? unavailable : typeof row.quantity === "string" ? exactQuantity(row.quantity) : number(row.quantity, { maximumFractionDigits: 8 });
      case "value": return row.value == null ? unavailable : currency(row.value);
      case "change": return row.asset.change === null ? unavailable : <span className={row.asset.change >= 0 ? "broker-positive" : "broker-negative"}>{number(row.asset.change, { style: "percent", signDisplay: "always", minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>;
    }
  }
  return <>
    <p className="broker-scrollHint broker-secondary">{t("broker.table.scroll")}</p>
    <div className="broker-tableScroll" role="region" tabIndex={0} aria-label={t(`broker.table.${mode}`)}>
      <table className="broker-financialTable">
        <caption className="sr-only">{t(`broker.table.${mode}`)}</caption>
        <thead><tr>{keys.map(key => <th key={key} scope="col" className={key === "asset" ? "broker-assetColumn" : ["type", "market"].includes(key) ? "" : "broker-numeric"} aria-sort={sort.key === key ? sort.direction : "none"}>
          <button onClick={() => onSort(toggleSort(sort, key))} aria-label={`${t("broker.table.sort")} ${t(columns[key])}, ${t(`broker.table.${toggleSort(sort, key).direction}`)}`}>{t(columns[key])}<span aria-hidden="true">{sort.key === key ? sort.direction === "ascending" ? "↑" : "↓" : "↕"}</span></button>
        </th>)}</tr></thead>
        <tbody>{mode === "discover" && <tr className="broker-featuredRow" onClick={event => {
          if (!(event.target as Element).closest("a")) router.push(demoMarketPath);
        }}>
          <th scope="row" className="broker-assetColumn"><Link href={demoMarketPath}><DemoMarketIdentity /></Link></th>
          <td><span className="broker-liveLabel">{t("demo.live")}</span></td>
          <td className="broker-secondary">{t("demo.network")}</td>
          <td className="broker-numeric">{unavailable}</td>
          <td className="broker-numeric">{unavailable}</td>
        </tr>}{rows.map(row => <tr key={row.asset.id} onClick={event => { if (!(event.target as Element).closest("a,button")) router.push(`/assets/${row.asset.id}`); }}>
          {keys.map(key => key === "asset" ? <th key={key} scope="row" className="broker-assetColumn">{cell(row, key)}</th> : <td key={key} className={["type", "market"].includes(key) ? "broker-secondary" : "broker-numeric"}>{cell(row, key)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </>;
}
