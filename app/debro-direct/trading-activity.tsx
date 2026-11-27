"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";

const activityTabs = ["open", "history", "balances"] as const;
const tabLabels = {
  open: "direct.section.openOrders",
  history: "direct.section.history",
  balances: "demo.balances",
} as const;

export default function TradingActivity({ open, history, balances, notice }: {
  open: ReactNode;
  history: ReactNode;
  balances: ReactNode;
  notice?: ReactNode;
}) {
  const { t } = getI18n();
  const [tab, setTab] = useState<(typeof activityTabs)[number]>("open");
  const id = useId();
  const buttons = useRef<HTMLDivElement>(null);
  const panels = { open, history, balances };
  return <section className="direct-card direct-activity" aria-label={t("demo.activity")}>
    <div className="direct-tabs" ref={buttons} role="tablist" aria-label={t("demo.activity")} onKeyDown={event => {
      const index = activityTabs.indexOf(tab);
      const last = activityTabs.length - 1;
      const next = event.key === "ArrowRight" ? (index + 1) % activityTabs.length
        : event.key === "ArrowLeft" ? (index + last) % activityTabs.length
          : event.key === "Home" ? 0 : event.key === "End" ? last : null;
      if (next === null) return;
      event.preventDefault();
      setTab(activityTabs[next]);
      buttons.current?.querySelectorAll("button")[next]?.focus();
    }}>
      {activityTabs.map(option => <button key={option} type="button" id={`${id}-${option}`}
        aria-controls={`${id}-panel`} role="tab" aria-selected={tab === option} tabIndex={tab === option ? 0 : -1}
        onClick={() => setTab(option)}>{t(tabLabels[option])}</button>)}
    </div>
    {notice}
    <div className="direct-activityPanel" id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${tab}`} tabIndex={0}>
      {panels[tab]}
    </div>
  </section>;
}
