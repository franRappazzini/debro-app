"use client";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "@/components/ui";
import { getI18n } from "@/lib/i18n/index.mts";
import { detailSideMode, type DetailSideMode } from "./detail-side-layout.mts";

type Layout = { mode: DetailSideMode; available: number; side: boolean };
const initialLayout: Layout = { mode: "none", available: 0, side: false };

function headerHeight(): number {
  return document.querySelector<HTMLElement>(".shell-header")?.getBoundingClientRect().height ?? 56;
}

function viewportHeight(): number {
  return window.visualViewport?.height ?? window.innerHeight;
}

/**
 * Pins the Buy/Sell ticket beside long research content and keeps it available
 * from a compact action when the layout stacks into one column.
 */
export default function DetailSide({ ticket, market, quickTrade = false }: {
  ticket: ReactNode;
  market?: ReactNode;
  quickTrade?: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>(initialLayout);
  const [ticketVisible, setTicketVisible] = useState(true);
  const [ticketKind, setTicketKind] = useState<string>();
  const [focusWithin, setFocusWithin] = useState(false);
  const { t } = getI18n();

  useEffect(() => {
    const element = root.current;
    const container = element?.closest<HTMLElement>(".detail-container");
    if (!element || !container) return;
    let active = true;
    const update = () => {
      if (!active) return;
      const order = element.querySelector<HTMLElement>(".ds-ticket");
      const info = element.querySelector<HTMLElement>(".detail-market");
      const side = container.getBoundingClientRect().width >= 960;
      const available = Math.max(0, viewportHeight() - headerHeight() - 36);
      const mode = detailSideMode({ sideLayout: side, available,
        ticketHeight: order?.scrollHeight ?? 0, marketHeight: info?.scrollHeight ?? 0 });
      setLayout(current => current.mode === mode && current.available === available && current.side === side
        ? current : { mode, available, side });
    };
    const observer = new ResizeObserver(update);
    observer.observe(container);
    const column = element.querySelector<HTMLElement>(".detail-side-column");
    const order = element.querySelector<HTMLElement>(".ds-ticket");
    const info = element.querySelector<HTMLElement>(".detail-market");
    if (column) observer.observe(column);
    if (order) observer.observe(order);
    if (info) observer.observe(info);
    window.addEventListener("resize", update);
    window.visualViewport?.addEventListener("resize", update);
    void document.fonts?.ready.then(update);
    update();
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener("resize", update);
      window.visualViewport?.removeEventListener("resize", update);
    };
    // Moving Market info out of the sticky column replaces its DOM node, so the
    // observers are rebuilt for the new placement.
  }, [layout.mode]);

  useEffect(() => {
    const order = root.current?.querySelector<HTMLElement>(".ds-ticket");
    if (!order) return;
    if (layout.side) return;
    const observer = new IntersectionObserver(entries => setTicketVisible(entries[0]?.isIntersecting ?? true));
    observer.observe(order);
    return () => observer.disconnect();
  }, [layout.side, layout.mode, ticketKind]);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const read = () => setTicketKind(element.querySelector<HTMLElement>(".ds-ticket")?.dataset.ticketKind);
    read();
    // The ticket can be replaced when it moves between edit, review and status.
    const observer = new MutationObserver(read);
    observer.observe(element, { attributes: true, attributeFilter: ["data-ticket-kind"], subtree: true, childList: true });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    let pending: ReturnType<typeof setTimeout> | undefined;
    const inside = () => Boolean(document.activeElement && element.contains(document.activeElement));
    const enter = () => { clearTimeout(pending); setFocusWithin(inside()); };
    const leave = () => { pending = setTimeout(() => setFocusWithin(inside()), 0); };
    document.addEventListener("focusin", enter);
    document.addEventListener("focusout", leave);
    return () => {
      clearTimeout(pending);
      document.removeEventListener("focusin", enter);
      document.removeEventListener("focusout", leave);
    };
  }, []);

  function openTicket() {
    const order = root.current?.querySelector<HTMLElement>(".ds-ticket");
    if (!order) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    order.scrollIntoView({ block: "start", behavior: reduced ? "auto" : "smooth" });
    const target = order.querySelector<HTMLElement>("input") ??
      order.querySelector<HTMLElement>("h2[tabindex='-1']") ??
      order.querySelector<HTMLElement>("button:not(:disabled), a[href]");
    target?.focus({ preventScroll: true });
  }

  const quick = quickTrade && !layout.side && !ticketVisible && !focusWithin && ticketKind !== "unavailable";
  const label = ticketKind === "review" ? t("detail.quickReview")
    : ticketKind === "status" ? t("detail.quickStatus") : t("detail.quickTrade");

  return <>
    <div ref={root} className="detail-side-root">
      <div className="detail-side-column" data-sticky={layout.mode}
        style={{ "--detail-available": `${layout.available}px` } as CSSProperties}>
        {ticket}
        {market && layout.mode !== "pinned" && market}
      </div>
      {market && layout.mode === "pinned" && <div className="detail-market-below">{market}</div>}
    </div>
    {quickTrade && <button type="button" className="detail-quick-trade" data-visible={quick ? "true" : undefined}
      onClick={openTicket}>
      <span>{label}</span><Icon name="arrow-down" size={16} />
    </button>}
  </>;
}
