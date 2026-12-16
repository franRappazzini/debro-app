import type { ReactNode } from "react";
import BuySellSelector from "./BuySellSelector";
import Button from "./Button";
import CompactControl, { CompactControlGroup } from "./CompactControl";
import FinancialText from "./FinancialText";
import Input from "./Input";
import Icon from "./Icon";
import KeyValueList, { type KeyValueItem } from "./KeyValueList";
import Surface from "./Surface";
import type { TradeSide } from "./buy-sell.mts";

type Identity = { logo: ReactNode; ticker: string; name: string };
type Action = { label: string; run: () => void; disabled?: boolean; loading?: boolean };
type Edit = {
  kind: "edit";
  side: TradeSide;
  changeSide: (side: TradeSide) => void;
  sideLabel: string;
  buy: string;
  sell: string;
  field: { id: string; label: string; denomination: string; value: string; change: (value: string) => void; focus?: () => void; error?: string };
  balance: { label: string; value: string; refresh?: Action };
  percentageLabel: string;
  percentages: { label: string; run: () => void; disabled: boolean; selected?: boolean }[];
  rows: readonly KeyValueItem[];
  status: ReactNode;
  settings?: ReactNode;
  action: Action;
};
type Review = {
  kind: "review";
  title: string;
  headingId: string;
  back: Action;
  sideLabel: string;
  primary: string;
  primaryLabel: string;
  denomination: string;
  rows: readonly KeyValueItem[];
  /** Collapsible order/cost detail rendered after the summary rows. */
  details?: ReactNode;
  validity: ReactNode;
  notice: string;
  instrumentNote: string;
  confirm: string;
  confirmation?: Action;
};

type Status = {
  kind: "status";
  title: string;
  state: "processing" | "checking" | "notice";
  description?: string;
  rows?: readonly KeyValueItem[];
  actions?: ReactNode;
};

export type InvestmentTicketProps = Identity & (Edit | Review | Status | { kind: "unavailable"; notice: string });

export default function InvestmentTicket(props: InvestmentTicketProps) {
  const identity = <div className="ds-ticket__identity">
    {props.logo}<span><strong>{props.ticker}</strong><span>{props.name}</span></span>
  </div>;

  return <Surface padding="md" className="ds-ticket" data-ticket-kind={props.kind}>
    {props.kind === "review" ? <>
      <div className="ds-ticket__reviewHeader">
        <h2 id={props.headingId} tabIndex={-1}>{props.title}</h2>
        <Button variant="ghost" size="sm" onClick={props.back.run}>{props.back.label}</Button>
      </div>
      {identity}
      <div className="ds-ticket__orderAmount">
        <p>{props.sideLabel} · {props.primaryLabel}</p>
        <div className="ds-ticket__orderFigure">
          <FinancialText variant="headline">{props.primary}</FinancialText>
          <FinancialText variant="secondary">{props.denomination}</FinancialText>
        </div>
      </div>
      <KeyValueList items={props.rows} />
      {props.details}
      {props.validity}
      <p className="ds-ticket__message">{props.instrumentNote}</p>
      <Button size="lg" fullWidth disabled={!props.confirmation || props.confirmation.disabled}
        loading={props.confirmation?.loading} onClick={props.confirmation?.run}>{props.confirm}</Button>
      {props.notice && <p className="ds-ticket__message">{props.notice}</p>}
    </> : identity}
    {props.kind === "status" && <>
      <div className="ds-ticket__outcome" data-state={props.state} role="status" aria-atomic="true">
        <div className="ds-ticket__reviewHeader">
          {props.state !== "notice" && <Icon name={props.state === "checking" ? "clock" : "loader"}
            className="ds-ticket__outcomeIcon" size={20} />}
          <h2>{props.title}</h2>
        </div>
        {props.description && <p className="ds-ticket__message">{props.description}</p>}
      </div>
      {!!props.rows?.length && <KeyValueList items={props.rows} />}
      {props.actions}
    </>}
    {props.kind === "unavailable" && <Button size="lg" fullWidth disabled>{props.notice}</Button>}
    {props.kind === "edit" && <>
      <BuySellSelector value={props.side} onChange={props.changeSide} label={props.sideLabel}
        buyLabel={props.buy} sellLabel={props.sell} />
      <Input id={props.field.id} label={props.field.label} trailing={props.field.denomination}
        value={props.field.value} onChange={event => props.field.change(event.target.value)} onFocus={props.field.focus} error={props.field.error}
        variant="filled" className="ds-ticket__financialInput" inputMode="decimal" autoComplete="off"
        maxLength={39} placeholder="0" />
      <p className="ds-ticket__balance"><span>{props.balance.label}</span><span>{props.balance.value}</span></p>
      {props.balance.refresh && <Button variant="ghost" size="sm" disabled={props.balance.refresh.disabled}
        loading={props.balance.refresh.loading} onClick={props.balance.refresh.run}>{props.balance.refresh.label}</Button>}
      <CompactControlGroup label={props.percentageLabel} layout="fullWidth">
        {props.percentages.map(option => <CompactControl key={option.label} disabled={option.disabled}
          selected={option.selected} onClick={option.run}>{option.label}</CompactControl>)}
      </CompactControlGroup>
      <KeyValueList items={props.rows} />
      <div className="ds-ticket__quoteStatus">{props.status}</div>
      {props.settings}
      <Button size="lg" fullWidth disabled={props.action.disabled} loading={props.action.loading}
        onClick={props.action.run}>{props.action.label}</Button>
    </>}
  </Surface>;
}
