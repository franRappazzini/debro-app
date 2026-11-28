"use client";

import Link from "next/link";
import { useSyncExternalStore, useState } from "react";
import { getI18n } from "@/lib/i18n/index.mts";
import type { TradeHistoryEntry } from "@/lib/debro-direct/trading-ledger.mts";
import { demoOnboardingState, onboardingDismissalKey } from "@/lib/debro-direct/onboarding.mts";
import type { TradeResult } from "@/lib/debro-direct/trading-intent.mts";
import type { DirectSnapshotDTO } from "@/lib/debro-direct/types.mts";

const { t } = getI18n();

function subscribe(onStoreChange: () => void) {
  if (typeof window === "undefined") return () => {};
  window.addEventListener("storage", onStoreChange);
  return () => window.removeEventListener("storage", onStoreChange);
}

/** Informational only: never gates the trading form or changes wallet/trade state. */
export default function DemoOnboarding({ walletAddress, snapshot, history, latestTrade }: {
  walletAddress: string;
  snapshot: DirectSnapshotDTO | null;
  history: readonly TradeHistoryEntry[] | null;
  latestTrade: TradeResult | null;
}) {
  const key = onboardingDismissalKey(walletAddress);
  const [locallyDismissed, setLocallyDismissed] = useState(false);
  // The server snapshot hides the card until hydration, so a returning wallet
  // never flashes a guide it already dismissed this session.
  const storedDismissed = useSyncExternalStore(subscribe,
    () => {
      try { return window.sessionStorage.getItem(key) === "1"; } catch { return false; }
    },
    () => true);
  const dismissed = storedDismissed || locallyDismissed;
  const state = demoOnboardingState({ snapshot, history, latestTrade, dismissed });
  if (dismissed || state === "hidden") return null;
  const funded = state === "funded";

  function dismiss() {
    try { window.sessionStorage.setItem(key, "1"); } catch { /* Session storage may be blocked. */ }
    setLocallyDismissed(true);
  }

  return <section className="direct-onboarding" aria-labelledby="direct-onboarding-title">
    <div className="direct-onboardingHeading">
      <div>
        <h2 id="direct-onboarding-title">{t("demo.onboarding.title")}</h2>
        <p className="direct-onboardingSubtitle">{t("demo.onboarding.subtitle")}</p>
      </div>
      <button type="button" className="direct-onboardingClose" aria-label={t("demo.onboarding.dismiss")} onClick={dismiss}>
        <span aria-hidden="true">×</span>
      </button>
    </div>
    <ol className="direct-onboardingSteps" role="list">
      <li className="direct-onboardingStep" data-current={!funded} aria-current={!funded ? "step" : undefined}>
        <span className="direct-onboardingBadge" data-complete={funded} aria-hidden="true">
          {funded ? <CheckIcon /> : "1"}
        </span>
        <div>
          <h3>{t("demo.onboarding.fundTitle")}</h3>
          <p>{t("demo.onboarding.fundDescription")}</p>
          {!funded && <Link className="direct-fundsLink" href="/demo-tokens">{t("demo.getFunds")}</Link>}
          {funded && <span className="sr-only">{t("demo.onboarding.completed")}</span>}
        </div>
      </li>
      <li className="direct-onboardingStep" data-current={funded} aria-current={funded ? "step" : undefined}>
        <span className="direct-onboardingBadge" aria-hidden="true">2</span>
        <div>
          <h3>{t("demo.onboarding.orderTitle")}</h3>
          <p>{t("demo.onboarding.orderDescription")}</p>
          {funded && <span className="sr-only">{t("demo.onboarding.active")}</span>}
        </div>
      </li>
    </ol>
  </section>;
}

function CheckIcon() {
  return <svg className="direct-onboardingCheck" viewBox="0 0 16 16" width="14" height="14" fill="none"
    stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M3 8.5 6.2 11.5 13 4.5" />
  </svg>;
}
