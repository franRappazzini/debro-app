import type { ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";

export interface HomeLayoutProps {
  invested: ReactNode;
  positions: ReactNode;
  market: ReactNode;
}

/**
 * Compact heading plus the two-column Home composition. The CSS container
 * query switches to one column in DOM order: invested, positions, market.
 */
export default function HomeLayout({ invested, positions, market }: HomeLayoutProps) {
  const { t } = getI18n();
  return (
    <div className="home">
      <header className="home-heading">
        <h1 className="home-heading__title">{t("broker.home.title")}</h1>
        <p className="home-heading__subtitle">{t("home.subtitle")}</p>
      </header>
      <div className="home-grid">
        <div className="home-column home-column--main">
          {invested}
          {positions}
        </div>
        <div className="home-column home-column--aside">{market}</div>
      </div>
    </div>
  );
}
