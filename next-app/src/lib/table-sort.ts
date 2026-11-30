/** Shared table sorting: parse a cell's text as a date, a number or text, and compare (client-safe, no DOM). */
export type SortKind = "date" | "number" | "text";
export type SortValue = { kind: SortKind; value: number | string } | null;

const MONTHS: Record<string, number> = { JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5, JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11 };

/** "17th NOV 2026 22:15", "17th NOV 2026", "2026-11-17", "2026-11-17 22:15" → epoch ms. */
export function parseDateText(text: string): number | null {
  const value = text.trim();
  let match = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[a-z]*,?\s+(\d{4})(?:[,\s]+(\d{1,2}):(\d{2}))?/.exec(value);
  if (match) {
    const month = MONTHS[match[2].toUpperCase()];
    if (month === undefined) return null;
    return Date.UTC(Number(match[3]), month, Number(match[1]), Number(match[4] ?? 0), Number(match[5] ?? 0));
  }
  match = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2}))?/.exec(value);
  if (match) return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4] ?? 0), Number(match[5] ?? 0));
  return null;
}

/** "1,23,456", "-66320", "−8,000", "₹ 5,000", "82%", "(1,200)" → number. Text with other words is not a number. */
export function parseNumberText(text: string): number | null {
  let value = text.trim().replace(/[₹$€£,\s]/g, "").replace(/[−–]/g, "-").replace(/%$/, "");
  let negative = false;
  if (/^\(.*\)$/.test(value)) { negative = true; value = value.slice(1, -1); }
  if (!/^[-+]?\d+(\.\d+)?$/.test(value)) return null;
  const number = Number(value);
  return Number.isFinite(number) ? (negative ? -number : number) : null;
}

/** Decide the column type from all its non-empty cells: dates if every one is a date, numbers if every one is a number, else text. */
export function columnKind(texts: string[]): SortKind {
  const filled = texts.map((text) => text.trim()).filter((text) => text && text !== "-" && text !== "—");
  if (!filled.length) return "text";
  if (filled.every((text) => parseDateText(text) !== null)) return "date";
  if (filled.every((text) => parseNumberText(text) !== null)) return "number";
  return "text";
}

export function sortValue(text: string, kind: SortKind): SortValue {
  const value = text.trim();
  if (!value || value === "-" || value === "—") return null;
  if (kind === "date") { const date = parseDateText(value); return date === null ? null : { kind, value: date }; }
  if (kind === "number") { const number = parseNumberText(value); return number === null ? null : { kind, value: number }; }
  return { kind, value };
}

const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Ascending compare; empty values always go last (in both directions, handled by caller via `direction`). */
export function compareSortValues(a: SortValue, b: SortValue, direction: "asc" | "desc" = "asc") {
  if (a === null && b === null) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  const result = typeof a.value === "number" && typeof b.value === "number" ? a.value - b.value : collator.compare(String(a.value), String(b.value));
  return direction === "asc" ? result : -result;
}

/** Stable sort of row indices by the given cell texts. */
export function sortedOrder(texts: string[], direction: "asc" | "desc"): number[] {
  const kind = columnKind(texts);
  const values = texts.map((text) => sortValue(text, kind));
  return texts.map((_, index) => index).sort((a, b) => compareSortValues(values[a], values[b], direction) || a - b);
}
