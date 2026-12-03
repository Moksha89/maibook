"use client";

import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { usePathname } from "next/navigation";

import { SmartFilter, type FilterField, type FilterValues } from "@/components/ui/smart-filter";

/**
 * Generic client-side funnel for every <table> that has no server filter of its own (dashboard, pop-ups,
 * report previews, logs, settings...). Quick search across all columns plus a value pick for columns with few
 * distinct values. Rows are only hidden/shown; nothing is refetched. Opt out with data-nofilter on the table
 * or any ancestor (pages whose toolbar already has a server-side SmartFilter). A previous sibling may set data-table-filter-target to place the funnel in a card header instead of its own row.
 */
type Entry = { id: number; table: HTMLTableElement; host: HTMLDivElement };
let nextId = 1;
const hosts = new WeakMap<HTMLTableElement, HTMLDivElement>();

function wrapperOf(table: HTMLTableElement): HTMLElement {
  const parent = table.parentElement;
  return parent && /overflow-x-auto|overflow-auto/.test(parent.className) ? parent : table;
}

/** A previous-sibling header slot (`data-table-filter-target`) parks the funnel in a card header instead of a new row. */
function filterTarget(wrapper: HTMLElement): HTMLElement | null {
  let sibling = wrapper.previousElementSibling;
  while (sibling) {
    const hit = sibling.hasAttribute("data-table-filter-target") ? sibling : sibling.querySelector("[data-table-filter-target]");
    if (hit instanceof HTMLElement) return hit;
    sibling = sibling.previousElementSibling;
  }
  return null;
}

function hostBelongs(entry: Entry): boolean {
  if (!entry.table.isConnected || !entry.host.isConnected) return false;
  const wrapper = wrapperOf(entry.table);
  const target = filterTarget(wrapper);
  return target ? entry.host.parentElement === target : entry.host.nextElementSibling === wrapper;
}

/** True once React has hydrated (or client-rendered) this node; touching un-hydrated server HTML causes hydration errors. */
function hydrated(node: Element | null) { return Boolean(node && Object.keys(node).some((key) => key.startsWith("__reactFiber$"))); }

function headerRow(table: HTMLTableElement) { return table.tHead?.rows[table.tHead.rows.length - 1] ?? null; }

function dataRows(table: HTMLTableElement) {
  const header = headerRow(table);
  const columns = header ? Array.from(header.cells).reduce((sum, cell) => sum + cell.colSpan, 0) : 0;
  return Array.from(table.tBodies).flatMap((body) => Array.from(body.rows)).filter((row) => !(row.cells.length === 1 && row.cells[0].colSpan > 1 && row.cells[0].colSpan >= columns - 1));
}

function cellAt(row: HTMLTableRowElement, column: number) {
  let index = 0;
  for (const cell of Array.from(row.cells)) { if (column >= index && column < index + cell.colSpan) return (cell.innerText || cell.textContent || "").trim(); index += cell.colSpan; }
  return "";
}

function columnsOf(table: HTMLTableElement) {
  const header = headerRow(table);
  if (!header) return [];
  const result: { index: number; label: string }[] = [];
  let index = 0;
  for (const cell of Array.from(header.cells)) {
    const label = (cell.textContent ?? "").replace(/[▲▼]/g, "").trim();
    if (label) result.push({ index, label });
    index += cell.colSpan;
  }
  return result;
}

function TableFunnel({ table }: { table: HTMLTableElement }) {
  const [values, setValues] = useState<FilterValues>({});
  const [tick, setTick] = useState(0);

  const apply = useCallback(() => {
    const term = (values.q ?? "").toLowerCase();
    const picks = Object.entries(values).filter(([key, value]) => key.startsWith("c") && value).map(([key, value]) => [Number(key.slice(1)), value] as const);
    for (const row of dataRows(table)) {
      const text = (row.innerText || row.textContent || "").toLowerCase();
      const match = (!term || text.includes(term)) && picks.every(([column, value]) => cellAt(row, column) === value);
      const display = match ? "" : "none";
      if (row.style.display !== display) row.style.display = display;
    }
  }, [table, values]);

  useEffect(() => {
    apply();
    let scheduled = false;
    const observer = new MutationObserver(() => { if (scheduled) return; scheduled = true; requestAnimationFrame(() => { scheduled = false; apply(); setTick((value) => value + 1); }); });
    for (const body of Array.from(table.tBodies)) observer.observe(body, { childList: true, subtree: true, characterData: true });
    return () => observer.disconnect();
  }, [table, apply]);

  void tick;
  const rows = dataRows(table);
  const fields: FilterField[] = [{ name: "q", label: "Search all columns", type: "search", placeholder: "Type to match any column" }];
  for (const column of columnsOf(table)) {
    const distinct = [...new Set(rows.map((row) => cellAt(row, column.index)).filter(Boolean))];
    if (distinct.length < 2 || distinct.length > 25 || distinct.some((value) => value.length > 40)) continue;
    fields.push({ name: `c${column.index}`, label: column.label, type: "select", section: "Columns", options: distinct.sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((value) => ({ value, label: value })) });
  }
  return <SmartFilter fields={fields} values={values} onApply={setValues} label="Filter table" />;
}

export function TableFilters() {
  const pathname = usePathname();
  const [entries, setEntries] = useState<Entry[]>([]);

  useEffect(() => {
    let scheduled = false;
    let pendingRetry = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let current: Entry[] = [];
    const scan = () => {
      scheduled = false;
      pendingRetry = false;
      const live = current.filter((entry) => hostBelongs(entry));
      for (const entry of current) if (!live.includes(entry)) { entry.host.remove(); hosts.delete(entry.table); }
      const added: Entry[] = [];
      document.querySelectorAll<HTMLTableElement>("table").forEach((table) => {
        if (hosts.has(table) || table.closest("[data-nofilter]") || !headerRow(table) || !table.tBodies.length) return;
        const wrapper = wrapperOf(table);
        if (!wrapper.parentElement) return;
        if (!hydrated(table) || !hydrated(wrapper.parentElement)) { pendingRetry = true; return; }
        const host = document.createElement("div");
        host.dataset.tableFilter = "";
        const target = filterTarget(wrapper);
        if (target) { host.className = "shrink-0"; target.appendChild(host); }
        else { host.className = "flex items-center justify-end gap-1 px-2 py-1"; wrapper.parentElement.insertBefore(host, wrapper); }
        hosts.set(table, host);
        added.push({ id: nextId++, table, host });
      });
      if (added.length || live.length !== current.length) { current = [...live, ...added]; setEntries(current); }
      if (pendingRetry) { clearTimeout(retryTimer); retryTimer = setTimeout(scan, 250); }
    };
    scan();
    const observer = new MutationObserver((records) => {
      if (records.every((record) => Array.from(record.addedNodes).every((node) => node instanceof HTMLElement && node.dataset.tableFilter !== undefined) && record.removedNodes.length === 0)) return;
      if (!scheduled) { scheduled = true; requestAnimationFrame(scan); }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => { observer.disconnect(); clearTimeout(retryTimer); for (const entry of current) { entry.host.remove(); hosts.delete(entry.table); } };
  }, [pathname]);

  return <>{entries.map((entry) => createPortal(<TableFunnel table={entry.table} />, entry.host, String(entry.id)))}</>;
}
