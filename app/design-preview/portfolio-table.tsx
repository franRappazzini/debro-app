"use client";
import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import FinancialTable from "./financial-table";
import { demoHoldings, valueHoldings, type Holding } from "./broker-data.mts";
import { sortFinancialRows, type SortState } from "./table-data.mts";
import HoldingsValue from "./holdings-value";
export default function PortfolioTable({ holdings = demoHoldings }: { holdings?: readonly Holding[] }) {
  const { t } = getI18n();
  const [sort, setSort] = useState<SortState>({ key: "value", direction: "descending" });
  const { total, positions } = valueHoldings(holdings);
  const rows = sortFinancialRows(positions.flatMap(position => position.asset ? [{ asset: position.asset, quantity: position.quantity, value: position.value }] : []), sort);
  return <><HoldingsValue total={total} /><FinancialTable rows={rows} mode="portfolio" sort={sort} onSort={setSort} />{!positions.length && <p className="broker-noResults">{t("broker.empty")}</p>}{positions.some(position => !position.asset) && <p role="status" className="broker-noResults">{t("broker.unavailable")}</p>}<p className="broker-secondary broker-portfolioNote">{t("broker.portfolio.scope")}</p></>;
}
