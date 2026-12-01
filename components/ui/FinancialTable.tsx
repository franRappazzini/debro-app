"use client";

import type { MouseEvent, ReactNode } from "react";
import { cx } from "./cx";
import SortableColumnHeader, { type SortDirection } from "./SortableColumnHeader";

export type FinancialTableAlign = "left" | "right";

export interface FinancialTableColumn<Row> {
  key: string;
  header: ReactNode;
  /** Column width, e.g. `"46%"`. Rendered through a colgroup. */
  width?: string;
  align?: FinancialTableAlign;
  sortable?: boolean;
  /** Localized accessible name for the sort button at the given direction. */
  sortAriaLabel?: (direction: SortDirection) => string;
  /** Render the cell; the consumer owns navigation and formatting. */
  render: (row: Row) => ReactNode;
  /** Render the cell as a row header (`th scope="row"`). */
  rowHeader?: boolean;
}

export interface FinancialTableSort {
  key: string;
  direction: SortDirection;
}

export interface FinancialTableProps<Row> {
  /** Accessible caption for the table. */
  label: string;
  columns: readonly FinancialTableColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  sort?: FinancialTableSort;
  onSort?: (key: string) => void;
  /** Pointer activation of a row (keyboard users reach the cell links). */
  onRowActivate?: (row: Row) => void;
  className?: string;
}

function nextDirection(current: FinancialTableSort | undefined, key: string): SortDirection {
  return current?.key === key && current.direction === "ascending" ? "descending" : "ascending";
}

/**
 * Typed, presentational financial table. It receives rows, column definitions,
 * alignment, sort state and callbacks; it imports no catalog, portfolio,
 * authentication or provider code. Consumers own formatting and navigation.
 */
export default function FinancialTable<Row>({
  label,
  columns,
  rows,
  rowKey,
  sort,
  onSort,
  onRowActivate,
  className,
}: FinancialTableProps<Row>) {
  function activateRow(event: MouseEvent<HTMLTableRowElement>, row: Row) {
    if (!onRowActivate) return;
    if ((event.target as Element).closest("a,button")) return;
    onRowActivate(row);
  }

  return (
    <table className={cx("ds-financial-table", className)}>
      <caption className="ds-visually-hidden">{label}</caption>
      <colgroup>
        {columns.map((column) => (
          <col key={column.key} style={column.width ? { width: column.width } : undefined} />
        ))}
      </colgroup>
      <thead>
        <tr>
          {columns.map((column) => {
            const align = column.align ?? "left";
            const active = column.sortable === true && sort?.key === column.key;
            return (
              <th
                key={column.key}
                scope="col"
                className={cx(align === "right" && "ds-financial-table__align-right")}
                aria-sort={column.sortable ? (active ? sort?.direction ?? "none" : "none") : undefined}
              >
                {column.sortable && onSort ? (
                  <SortableColumnHeader
                    label={column.header}
                    sortKey={column.key}
                    activeKey={sort?.key}
                    direction={sort?.direction}
                    onSort={onSort}
                    align={align}
                    ariaLabel={column.sortAriaLabel?.(nextDirection(sort, column.key)) ?? String(column.header)}
                  />
                ) : (
                  <span className="ds-financial-table__label">{column.header}</span>
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} onClick={onRowActivate ? (event) => activateRow(event, row) : undefined}>
            {columns.map((column) => {
              const align = column.align ?? "left";
              const cell = column.render(row);
              const cellClass = cx(align === "right" && "ds-financial-table__align-right");
              return column.rowHeader ? (
                <th key={column.key} scope="row" className={cellClass}>
                  {cell}
                </th>
              ) : (
                <td key={column.key} className={cellClass}>
                  {cell}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
