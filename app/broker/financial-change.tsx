import { marketPercent, numeric } from "./market-presentation.mts";
export default function FinancialChange({ value, className }: { value: string | number | null; className?: string }) {
 const raw=value===null?null:String(value), n=numeric(raw);
 const rounded=n===null?null:Number(n.toFixed(2));
 const tone=rounded===null||rounded===0?"neutral":rounded>0?"positive":"negative";
 return <span className={["ds-financial",rounded===null?"market-change-unavailable":"",className??""].filter(Boolean).join(" ")} data-tone={tone}>{marketPercent(raw)}</span>;
}
