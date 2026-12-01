import type { ReactNode } from "react";
export interface KeyValueItem { label: ReactNode; value: ReactNode }
export interface KeyValueListProps { items: readonly KeyValueItem[] }
export default function KeyValueList({ items }: KeyValueListProps) { return <dl className="ds-key-value">{items.map((item, index) => <div key={index}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>; }
