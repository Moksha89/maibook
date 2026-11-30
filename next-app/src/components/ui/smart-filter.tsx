"use client";

import { useEffect, useRef, useState, useTransition, type FormEvent } from "react";
import { usePathname, useRouter } from "next/navigation";
import { Filter, X } from "lucide-react";

import { startProgress } from "@/components/ui/nav-progress";

export interface FilterOption { value: string; label: string }
export interface FilterField {
  name: string;
  label: string;
  type: "search" | "text" | "select" | "date" | "number";
  options?: FilterOption[];
  placeholder?: string;
  /** Popover section heading (fields with the same section are grouped). */
  section?: string;
  /** Span both grid columns. */
  wide?: boolean;
}

export type FilterValues = Record<string, string>;

const inputClass = "h-7 w-full min-w-0 rounded-md border border-[#d5dbe6] bg-white px-2 text-xs text-[#0d1a2c] outline-none focus:border-[#3b5fd4]";

/** Active, displayable value of a field ("" when unset). */
function shown(field: FilterField, value: string | undefined) {
  if (!value) return "";
  if (field.type === "select") return field.options?.find((option) => option.value === value)?.label ?? value;
  return value;
}

/**
 * Compact funnel filter: an icon button (badge = active filter count) opening a small popover with the
 * fields grouped in labelled sections, plus removable chips for active filters.
 * URL mode (default): applies by replacing the query string (keeps `keep` params, drops `page`).
 * Client mode: pass `onApply` and the parent filters its own rows.
 */
export function SmartFilter({ fields, values, keep = {}, onApply, label = "Filter", align = "right", chips = true }: { fields: FilterField[]; values: FilterValues; keep?: FilterValues; onApply?: (values: FilterValues) => void; label?: string; align?: "left" | "right"; chips?: boolean }) {
  const router = useRouter();
  const pathname = usePathname();
  const [, startTransition] = useTransition();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const active = fields.filter((field) => values[field.name]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => { if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("mousedown", close); document.removeEventListener("keydown", escape); };
  }, [open]);

  function apply(next: FilterValues) {
    const clean: FilterValues = {};
    for (const field of fields) if (next[field.name]) clean[field.name] = next[field.name];
    setOpen(false);
    if (onApply) { onApply(clean); return; }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(keep)) if (value) params.set(key, value);
    for (const [key, value] of Object.entries(clean)) params.set(key, value);
    const query = params.toString();
    startProgress();
    startTransition(() => router.replace(query ? `${pathname}?${query}` : pathname));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const next: FilterValues = {};
    for (const [key, value] of new FormData(event.currentTarget)) if (typeof value === "string" && value.trim() !== "") next[key] = value.trim();
    apply(next);
  }

  const sections: [string, FilterField[]][] = [];
  for (const field of fields) {
    const key = field.section ?? "";
    const found = sections.find(([name]) => name === key);
    if (found) found[1].push(field); else sections.push([key, [field]]);
  }

  return (
    <div ref={rootRef} className="relative flex flex-wrap items-center justify-end gap-1" data-smart-filter>
      {chips ? active.map((field) => <button key={field.name} type="button" onClick={() => { const next = { ...values }; delete next[field.name]; apply(next); }} title={`Remove ${field.label}`} className="inline-flex h-6 max-w-[180px] items-center gap-1 rounded-full border border-[#c9d6f5] bg-[#eef3ff] px-2 text-[11px] font-semibold text-[#2c4aa8] hover:bg-[#dfe8ff]"><span className="truncate">{field.label}: {shown(field, values[field.name])}</span><X className="size-3 shrink-0" /></button>) : null}
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={label} title={label} className={`relative grid size-7 place-items-center rounded-md border bg-white text-[#203650] hover:border-[#3b5fd4] hover:text-[#3b5fd4] ${active.length ? "border-[#3b5fd4] text-[#3b5fd4]" : "border-[#d5dbe6]"}`}>
        <Filter className="size-3.5" />
        {active.length ? <span className="absolute -right-1.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-[#3b5fd4] px-1 text-[9px] font-bold text-white">{active.length}</span> : null}
      </button>
      {open ? (
        <form autoComplete="off" onSubmit={submit} className={`absolute top-8 z-40 w-[min(92vw,380px)] rounded-lg border bg-white p-3 text-left shadow-lg ${align === "right" ? "right-0" : "left-0"}`}>
          <div className="max-h-[60vh] space-y-3 overflow-y-auto">
            {sections.map(([section, items]) => (
              <fieldset key={section || "main"} className="min-w-0">
                {section ? <legend className="mb-1 text-[10px] font-bold uppercase tracking-wide text-[#647386]">{section}</legend> : null}
                <div className="grid grid-cols-2 gap-2">
                  {items.map((field) => (
                    <label key={field.name} className={`flex min-w-0 flex-col gap-0.5 ${field.wide || field.type === "search" ? "col-span-2" : ""}`}>
                      <span className="text-[11px] font-semibold text-[#3b4d63]">{field.label}</span>
                      {field.type === "select" ? (
                        <select name={field.name} defaultValue={values[field.name] ?? ""} autoComplete="off" className={inputClass}><option value="">Any</option>{field.options?.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
                      ) : (
                        <input name={field.name} type={field.type === "search" ? "search" : field.type === "text" ? "text" : field.type} step={field.type === "number" ? "any" : undefined} defaultValue={values[field.name] ?? ""} placeholder={field.placeholder} autoFocus={field.type === "search"} autoComplete="off" className={inputClass} />
                      )}
                    </label>
                  ))}
                </div>
              </fieldset>
            ))}
          </div>
          <div className="mt-3 flex items-center justify-end gap-1.5 border-t pt-2">
            <button type="button" onClick={() => apply({})} className="h-7 rounded-md px-2.5 text-xs font-semibold text-[#647386] hover:text-[#0d1a2c]">Clear</button>
            <button type="submit" className="h-7 rounded-md bg-[#3b5fd4] px-3 text-xs font-semibold text-white hover:brightness-110">Apply</button>
          </div>
        </form>
      ) : null}
    </div>
  );
}
