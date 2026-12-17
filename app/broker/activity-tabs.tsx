"use client";

import { useState, type ReactNode } from "react";
import { Tabs } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";

export default function ActivityTabs({ label, primaryLabel, primary, history, developmentHistory = false }: { label: string; primaryLabel: string; primary: ReactNode; history?: ReactNode; developmentHistory?: boolean }) {
  const { t } = getI18n();
  const [tab, setTab] = useState<"primary" | "history">("primary");
  const [visited, setVisited] = useState(false);
  const supported = (process.env.NEXT_PUBLIC_DEBRO_CANARY === "true" || developmentHistory) && Boolean(history);
  return <Tabs className="activity-tabs" label={label} value={supported ? tab : "primary"} keepMounted onChange={value => { setTab(value); if (value === "history") setVisited(true); }} options={[
    { value: "primary", label: primaryLabel, content: primary },
    ...(supported ? [{ value: "history" as const, label: t("history.tab"), content: visited ? history : null }] : []),
  ]} />;
}
