"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";
import { activeNavigation, brokerNavigation } from "./broker-data.mts";
import Icon from "./icons";
import GlobalSearch from "./global-search";
import { PreviewHistory } from "./navigation-history";
export default function BrokerShell({ children }: { children: React.ReactNode }) {
  const { t } = getI18n();
  const active = activeNavigation(usePathname());
  return <div className="broker-shell">
    <header className="broker-header">
      <div className="broker-headerTop">
        <Link href="/design-preview" aria-label={t("brand.name")} className="broker-brand"><span className="broker-logo" /></Link>
        <div className="broker-headerActions"><GlobalSearch /><button className="broker-iconButton" disabled aria-label={t("broker.notifications")}><Icon name="bell" /></button><button className="broker-iconButton broker-avatar" disabled aria-label={t("broker.account")}><Icon name="account" /></button></div>
      </div>
      <nav className="broker-nav" aria-label={t("broker.nav.label")}>
        {brokerNavigation.map(item => item.href ? <Link key={item.id} href={item.href} aria-current={active === item.id ? "page" : undefined}><Icon name={item.id} /><span>{t(item.label)}</span></Link> : <button key={item.id} disabled title={t("broker.disabled")}><Icon name={item.id} /><span>{t(item.label)}</span></button>)}
      </nav>
    </header>
    <div className="broker-demo"><span>{t("broker.demo")}</span><p>{t("broker.demo.description")}</p></div>
    <PreviewHistory>{children}</PreviewHistory>
  </div>;
}
