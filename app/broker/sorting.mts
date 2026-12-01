export type SortKey = "asset" | "type" | "market" | "price" | "change" | "quantity" | "value";
export type SortState = { key: SortKey; direction: "ascending" | "descending" };

/**
 * Structural asset shape required for deterministic table ordering. Keeping the
 * comparator independent of illustrative fixtures lets authenticated surfaces
 * reuse the exact existing ordering without bundling demo data.
 */
export type SortableAsset = {
  ticker: string;
  type: string | null;
  exchange: string | null;
  priceUsd: number | null;
  change: number | null;
};

export type SortableRow = {
  asset: SortableAsset;
  quantity?: number | string;
  value?: number | null;
};

export function toggleSort(sort: SortState, key: SortKey): SortState {
  return { key, direction: sort.key === key && sort.direction === "ascending" ? "descending" : "ascending" };
}

function sortValue(row: SortableRow, key: SortKey) {
  switch (key) {
    case "asset": return row.asset.ticker;
    case "type": return row.asset.type;
    case "market": return row.asset.exchange;
    case "price": return row.asset.priceUsd;
    case "change": return row.asset.change;
    case "quantity": return row.quantity;
    case "value": return row.value;
  }
}

export function sortFinancialRows<Row extends SortableRow>(rows: readonly Row[], sort: SortState) {
  const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
  return [...rows].sort((a, b) => {
    const av = sortValue(a, sort.key), bv = sortValue(b, sort.key);
    // Unknown values stay last in either direction; ties use ticker A–Z.
    if (av == null && bv != null) return 1;
    if (bv == null && av != null) return -1;
    let comparison = av == null || bv == null ? 0 : typeof av === "number" && typeof bv === "number" ? av - bv : collator.compare(String(av), String(bv));
    if (sort.key === "quantity" && av != null && bv != null) {
      const [aw, af = ""] = String(av).split("."), [bw, bf = ""] = String(bv).split(".");
      const places = Math.max(af.length, bf.length);
      const ai = BigInt(aw + af.padEnd(places, "0")), bi = BigInt(bw + bf.padEnd(places, "0"));
      comparison = ai < bi ? -1 : ai > bi ? 1 : 0;
    }
    return comparison * (sort.direction === "ascending" ? 1 : -1) || collator.compare(a.asset.ticker, b.asset.ticker);
  });
}
