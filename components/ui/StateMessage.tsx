import type { ReactNode } from "react";
import { cx } from "./cx";
import Icon, { type IconName } from "./Icon";

export type StateKind = "loading" | "empty" | "unavailable" | "error" | "stale" | "info";

const icons: Record<StateKind, IconName> = {
  loading: "loader",
  empty: "inbox",
  unavailable: "slash",
  error: "alert",
  stale: "clock",
  info: "info",
};

export interface StateMessageProps {
  kind: StateKind;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export default function StateMessage({ kind, title, description, action, className }: StateMessageProps) {
  return (
    <div className={cx("ds-state", className)} data-kind={kind} role={kind === "error" ? "alert" : "status"}>
      <Icon name={icons[kind]} className="ds-state__icon" />
      <div className="ds-state__body">
        <p className="ds-state__title">{title}</p>
        {description && <p className="ds-state__description">{description}</p>}
        {action && <div className="ds-state__action">{action}</div>}
      </div>
    </div>
  );
}
