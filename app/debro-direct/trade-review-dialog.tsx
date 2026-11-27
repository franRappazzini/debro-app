"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import { getI18n } from "@/lib/i18n/index.mts";

export default function TradeReviewDialog({ title, confirmation, onConfirm, onCancel, children }: {
  title: string;
  confirmation: string;
  onConfirm?: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  const { t } = getI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    cancel.current?.focus();
    return () => { element?.close(); };
  }, []);

  function close(action: () => void) {
    if (!dialog.current?.open) return;
    // Leave the browser top layer before Privy opens its wallet prompt.
    dialog.current.close();
    action();
  }

  return <dialog ref={dialog} className="direct-reviewDialog" aria-labelledby="direct-review-title"
    onCancel={event => { event.preventDefault(); close(onCancel); }}
    onKeyDown={event => {
      if (event.key !== "Tab") return;
      const first = cancel.current;
      const last = event.currentTarget.querySelector<HTMLButtonElement>("[data-confirm]") ?? first;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    }}>
    <header><h2 id="direct-review-title">{title}</h2></header>
    <div className="direct-reviewBody">{children}</div>
    <footer>
      <button ref={cancel} className="direct-button direct-buttonSecondary" onClick={() => close(onCancel)}>{t("demo.cancel")}</button>
      {onConfirm && <button data-confirm className="direct-button" onClick={() => close(onConfirm)}>{confirmation}</button>}
    </footer>
  </dialog>;
}
