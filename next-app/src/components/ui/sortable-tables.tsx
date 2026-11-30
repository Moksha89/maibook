"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { sortedOrder } from "@/lib/table-sort";

/**
 * App-wide header sorting for every <table> (pages, modals, report previews). Click a header: ascending; again: descending.
 * Reorders body rows in place only (row contents, e.g. running balances, are untouched); the server order stays until a header is clicked.
 * Opt out with data-nosort on a <table> or <th>. Rows whose single cell spans the table (empty/total rows) stay at the bottom.
 */
type State = { column: number; direction: "asc" | "desc" };
const states = new WeakMap<HTMLTableElement, State>();
const originals = new WeakMap<HTMLTableSectionElement, HTMLTableRowElement[]>();

function headerCells(table: HTMLTableElement) {
  const row = table.tHead?.rows[table.tHead.rows.length - 1];
  return row ? Array.from(row.cells) : [];
}

function cellText(row: HTMLTableRowElement, column: number) {
  let index = 0;
  for (const cell of Array.from(row.cells)) {
    if (column >= index && column < index + cell.colSpan) return cell.dataset.sortValue ?? cell.innerText ?? cell.textContent ?? "";
    index += cell.colSpan;
  }
  return "";
}

function columnIndex(cell: HTMLTableCellElement) {
  let index = 0;
  for (const other of Array.from((cell.parentElement as HTMLTableRowElement).cells)) { if (other === cell) return index; index += other.colSpan; }
  return index;
}

function applySort(table: HTMLTableElement) {
  const state = states.get(table);
  if (!state) return;
  for (const body of Array.from(table.tBodies)) {
    const rows = Array.from(body.rows);
    const columns = headerCells(table).reduce((sum, cell) => sum + cell.colSpan, 0);
    const pinned = rows.filter((row) => row.cells.length === 1 && row.cells[0].colSpan > 1 && row.cells[0].colSpan >= columns - 1);
    const data = rows.filter((row) => !pinned.includes(row));
    const order = sortedOrder(data.map((row) => cellText(row, state.column)), state.direction);
    const next = [...order.map((index) => data[index]), ...pinned];
    if (next.every((row, index) => rows[index] === row)) continue;
    observer?.disconnect();
    for (const row of next) body.appendChild(row);
    observeAll();
  }
  headerCells(table).forEach((cell) => {
    const active = columnIndex(cell) === state.column;
    cell.setAttribute("aria-sort", active ? (state.direction === "asc" ? "ascending" : "descending") : "none");
    const arrow = cell.querySelector<HTMLElement>("[data-sort-arrow]");
    if (arrow) arrow.textContent = active ? (state.direction === "asc" ? " ▲" : " ▼") : "";
  });
}

function enhance(table: HTMLTableElement) {
  if (table.dataset.nosort !== undefined || table.dataset.sortReady) return;
  const cells = headerCells(table);
  if (!cells.length || !table.tBodies.length) return;
  table.dataset.sortReady = "1";
  for (const body of Array.from(table.tBodies)) if (!originals.has(body)) originals.set(body, Array.from(body.rows));
  for (const cell of cells) {
    if (cell.dataset.nosort !== undefined || !(cell.textContent ?? "").trim()) continue;
    cell.style.cursor = "pointer";
    cell.style.userSelect = "none";
    cell.title = cell.title || "Sort";
    if (!cell.querySelector("[data-sort-arrow]")) { const arrow = document.createElement("span"); arrow.dataset.sortArrow = ""; arrow.style.fontSize = "9px"; cell.appendChild(arrow); }
    cell.addEventListener("click", (event) => {
      if ((event.target as HTMLElement).closest("a,button,input,select,label")) return;
      const column = columnIndex(cell);
      const current = states.get(table);
      states.set(table, { column, direction: current?.column === column && current.direction === "asc" ? "desc" : "asc" });
      applySort(table);
    });
  }
}

let observer: MutationObserver | null = null;
let scheduled = false;
function scan() {
  scheduled = false;
  document.querySelectorAll("table").forEach((table) => { enhance(table); applySort(table); });
}
function observeAll() { observer?.observe(document.body, { childList: true, subtree: true }); }

export function SortableTables() {
  const pathname = usePathname();
  const search = useSearchParams();
  useEffect(() => {
    scan();
    observer = new MutationObserver(() => { if (!scheduled) { scheduled = true; requestAnimationFrame(scan); } });
    observeAll();
    return () => { observer?.disconnect(); observer = null; };
  }, [pathname, search]);
  return null;
}
