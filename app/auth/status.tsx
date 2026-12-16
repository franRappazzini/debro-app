import type { ReactNode } from "react";
import Skeleton from "@/components/ui/Skeleton";
import Surface from "@/components/ui/Surface";
import { getI18n } from "@/lib/i18n/index.mts";

export function AuthCard({
  heading,
  description,
  children,
}: {
  heading: string;
  description?: string;
  children?: ReactNode;
}) {
  const { t } = getI18n();
  return (
    <main id="main-content" tabIndex={-1} className="auth-page">
      <Surface as="section" className="auth-card" aria-labelledby="auth-title">
        <span className="auth-brand" role="img" aria-label={t("brand.name")} />
        <h1 id="auth-title">{heading}</h1>
        {description && <p className="auth-description">{description}</p>}
        {children && <div className="auth-content">{children}</div>}
        {process.env.NEXT_PUBLIC_DEBRO_CANARY !== "true" && <p className="auth-note">{t("auth.developmentNotice")}</p>}
      </Surface>
    </main>
  );
}

export default function AuthStatus() {
  return <main id="main-content" tabIndex={-1} className="auth-status" aria-busy="true">
    <span className="sr-only" role="status">{getI18n().t("auth.resolving")}</span>
    <div className="auth-skeleton" aria-hidden="true">
      <Skeleton className="auth-skeletonBrand" width={112} height={21} />
      <Skeleton className="auth-skeletonHeading" width={140} height={30} />
      <Skeleton className="auth-skeletonValue" width={220} height={96} />
      {[0, 1, 2].map(row => <Skeleton className="auth-skeletonRow" width="100%" height={52} key={row} />)}
    </div>
  </main>;
}
