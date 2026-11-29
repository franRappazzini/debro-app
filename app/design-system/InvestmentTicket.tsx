"use client";

import { useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import {
  Button,
  BuySellSelector,
  CompactControl,
  CompactControlGroup,
  FinancialText,
  SegmentedControl,
  type TradeSide,
} from "@/components/ui";
import { percents, type Percent, type TicketUnit } from "./specimen-data.mts";
import { ticketAmountLabelKey, ticketDenomination, ticketReviewKey } from "./ticket-data.mts";

export interface InvestmentTicketProps {
  side: TradeSide;
  onSideChange: (side: TradeSide) => void;
  percent: Percent;
  onPercentChange: (percent: Percent) => void;
  initialUnit: TicketUnit;
}

/**
 * Illustrative only. Nothing here requests a quote, connects a wallet,
 * converts an amount or submits an order.
 */
export default function InvestmentTicket({
  side,
  onSideChange,
  percent,
  onPercentChange,
  initialUnit,
}: InvestmentTicketProps) {
  const { t, currency, number } = getI18n();
  const [unit, setUnit] = useState<TicketUnit>(initialUnit);
  const [amount, setAmount] = useState(() => number(1000, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  const [reviewed, setReviewed] = useState(false);
  const denomination = ticketDenomination(unit, t("designSystem.ticket.denomination"), t("designSystem.ticket.assetSymbol"));

  return (
    <div className="ds-ticket">
      <div className="ds-ticket__asset">
        <span className="ds-ticket__mark" aria-hidden="true">
          {t("designSystem.ticket.assetInitials")}
        </span>
        <div className="ds-ticket__assetText">
          <p className="ds-ticket__assetName">{t("designSystem.ticket.assetName")}</p>
          <p className="ds-ticket__assetMeta">
            {t("designSystem.ticket.assetSymbol")} · {t("designSystem.ticket.referencePrice")}
          </p>
        </div>
        <FinancialText className="ds-ticket__price">{currency(182.4)}</FinancialText>
      </div>

      <BuySellSelector
        value={side}
        onChange={onSideChange}
        buyLabel={t("designSystem.buy")}
        sellLabel={t("designSystem.sell")}
        label={t("designSystem.ticket.sideLabel")}
      />

      <SegmentedControl<TicketUnit>
        label={t("designSystem.ticket.unitLabel")}
        value={unit}
        onChange={setUnit}
        options={[
          { value: "usd", label: t("designSystem.ticket.unitUsd") },
          { value: "units", label: t("designSystem.ticket.unitUnits") },
        ]}
      />

      <div className="ds-ticket__amount">
        <label className="ds-visually-hidden" htmlFor="ds-ticket-amount">
          {t(ticketAmountLabelKey(unit))}
        </label>
        <input
          id="ds-ticket-amount"
          className="ds-ticket__amountInput"
          inputMode="decimal"
          value={amount}
          aria-describedby="ds-ticket-denomination"
          onChange={(event) => setAmount(event.target.value)}
        />
        <span id="ds-ticket-denomination" className="ds-ticket__denomination">
          {denomination}
        </span>
      </div>

      <CompactControlGroup label={t("designSystem.percent.label")} layout="fullWidth">
        {percents.map((value) => (
          <CompactControl key={value} selected={percent === value} onClick={() => onPercentChange(value)}>
            {value === "max" ? t("designSystem.percent.max") : `${value}%`}
          </CompactControl>
        ))}
      </CompactControlGroup>
      <p className="ds-ticket__note">{t("designSystem.ticket.percentNote")}</p>

      <Button fullWidth onClick={() => setReviewed(true)}>
        {t(ticketReviewKey(side))}
      </Button>
      {reviewed && (
        <p className="ds-ticket__note" role="status">
          {t("designSystem.ticket.reviewNote")}
        </p>
      )}

      <div className="ds-ticket__available">
        <span>{t("designSystem.ticket.available")}</span>
        <span>
          {t("designSystem.ticket.illustrative")} ·{" "}
          <FinancialText variant="secondary">{currency(12500)}</FinancialText>
        </span>
      </div>
      <p className="ds-ticket__note">{t("designSystem.ticket.balanceNote")}</p>
      <p className="ds-ticket__note ds-ticket__disclaimer">{t("designSystem.ticket.note")}</p>
    </div>
  );
}
