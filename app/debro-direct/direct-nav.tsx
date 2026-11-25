"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { getI18n } from "@/lib/i18n/index.mts";

export default function DirectNav() {
  const { t } = getI18n();
  const pathname = usePathname();
  const marketCurrent = pathname === "/debro-direct";
  const tokensCurrent = pathname === "/debro-direct/demo-tokens";
  return <nav className="direct-nav" aria-label={t("direct.nav.label")}>
    {marketCurrent
      ? <span className="direct-navItem" aria-current="page">{t("direct.nav.market")}</span>
      : <Link href="/debro-direct" className="direct-navItem">{t("direct.nav.market")}</Link>}
    {tokensCurrent
      ? <span className="direct-navItem" aria-current="page">
        {t("direct.nav.demoTokens")} <small>{t("direct.nav.demoTokensSoon")}</small>
      </span>
      : <Link href="/debro-direct/demo-tokens" className="direct-navItem">
        {t("direct.nav.demoTokens")} <small>{t("direct.nav.demoTokensSoon")}</small>
      </Link>}
    <Link href="/" className="direct-navItem">{t("direct.nav.back")}</Link>
  </nav>;
}
