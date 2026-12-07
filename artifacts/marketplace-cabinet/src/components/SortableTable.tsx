import { Fragment, useState, type ReactNode } from "react";
import { ArrowDown, ArrowDownUp, ArrowUp } from "lucide-react";
import "./sortable-table.css";

type SortValue = string | number | null | undefined;
export type Sort = { key: string; ascending: boolean };
export type SortColumn<Row> = {
  key: string;
  title: string;
  value: (row: Row) => SortValue;
  render?: (row: Row) => ReactNode;
  numeric?: boolean;
  sortable?: boolean;
};
const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

function compare(a: SortValue, b: SortValue, ascending: boolean) {
  if (a == null || a === "") return b == null || b === "" ? 0 : 1;
  if (b == null || b === "") return -1;
  const delta = typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
  return ascending ? delta : -delta;
}

export default function SortableTable<Row>({ label, rows, columns, rowKey, rowClassName, initialSort, order, onSort, expanded, limit, sticky = false }: {
  label: string;
  rows: readonly Row[];
  columns: readonly SortColumn<Row>[];
  rowKey: (row: Row) => string | number;
  rowClassName?: (row: Row) => string | undefined;
  initialSort?: Sort;
  order?: Sort;
  onSort?: (sort: Sort) => void;
  expanded?: (row: Row) => ReactNode;
  limit?: number;
  sticky?: boolean | string;
}) {
  const [localSort, setSort] = useState<Sort | undefined>(initialSort);
  const sort = order ?? localSort;
  const column = columns.find(item => item.key === sort?.key);
  const pinnedColumn = sticky === true ? columns[0]?.key : sticky;
  const ordered = column && sort
    ? [...rows].sort((a, b) => compare(column.value(a), column.value(b), sort.ascending))
    : rows;
  return <div className={"table-wrap sortable-table-wrap" + (sticky ? " sortable-table-sticky" : "")} role="region" aria-label={label} tabIndex={0}>
    <table className="table sortable-table">
      <thead><tr>{columns.map(item => {
        const active = sort?.key === item.key;
        const Icon = active ? (sort.ascending ? ArrowUp : ArrowDown) : ArrowDownUp;
        return <th scope="col" key={item.key} className={item.numeric ? "sortable-numeric" : undefined} data-pinned={item.key === pinnedColumn || undefined}
          aria-sort={active ? (sort.ascending ? "ascending" : "descending") : undefined}>
          {item.sortable === false ? item.title : <button type="button" onClick={() => (onSort ?? setSort)({ key: item.key, ascending: active ? !sort.ascending : !item.numeric })}>
            {item.title}<Icon size={13} aria-hidden="true" />
          </button>}
        </th>;
      })}</tr></thead>
      <tbody>{(limit === undefined ? ordered : ordered.slice(0, limit)).map(row => {
        const detail = expanded?.(row);
        return <Fragment key={rowKey(row)}>
          <tr className={rowClassName?.(row)}>{columns.map(item => <td key={item.key} className={item.numeric ? "sortable-numeric" : undefined} data-pinned={item.key === pinnedColumn || undefined}>
            {item.render ? item.render(row) : item.value(row) ?? "—"}
          </td>)}</tr>
          {detail && <tr className="sortable-detail"><td colSpan={columns.length}>{detail}</td></tr>}
        </Fragment>;
      })}</tbody>
    </table>
  </div>;
}
