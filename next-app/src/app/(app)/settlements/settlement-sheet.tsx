"use client";

import { useMemo, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";

import { Check, MessageSquare, X } from "lucide-react";

import { previewCommissionTotal, type AgentSplit } from "@/lib/services/identifier-agent-assignment";
import { Button } from "@/components/ui/button";
import { SmartFilter, type FilterValues } from "@/components/ui/smart-filter";
import { toast } from "@/components/ui/toast";
import type { ActionState } from "@/lib/actions/types";
import { createSettlementAction } from "./actions";

export interface SheetRow { id: string; value: string;
  type: string; companyId: string; companyName: string; agentName: string; siteName: string; appliedPercent: number;
  /** Multi sub-agent IDs: each sub-agent's own % of the total (first = primary). */
  parts?: { name: string; percent: number }[];
  /** Present when any agent on the ID has commission (CM) on. */
  cmSplits?: AgentSplit[] }

const money = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 0, signDisplay: "negative" });

function Row({ row, hidden }: { row: SheetRow; hidden?: boolean }) {
  const router = useRouter();
  const [amountText, setAmountText] = useState("");
  const [remarkOpen, setRemarkOpen] = useState(false);
  const [remark, setRemark] = useState("");
  const [pending, startTransition] = useTransition();
  const amount = Number(amountText);
  const valid = amountText.trim() !== "" && Number.isFinite(amount) && amount !== 0;
  const share = valid ? Math.round(amount * row.appliedPercent) / 100 || 0 : null;
  const commission = valid && row.cmSplits ? previewCommissionTotal(amount, row.type === "SUB_AGENT" ? "SUB_AGENT" : "AGENT", row.cmSplits) : 0;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || pending) return;
    const data = new FormData();
    data.set("companyId", row.companyId);
    data.set("identifierId", row.id);
    data.set("amount", String(amount));
    data.set("settlementDate", new Date().toLocaleDateString("en-CA"));
    data.set("idempotencyKey", crypto.randomUUID());
    // A custom remark replaces the default "Settlement <ID>"; left empty, the default is used.
    if (remark.trim()) data.set("remarks", remark.trim());
    startTransition(async () => {
      const result: ActionState = await createSettlementAction({} as ActionState, data);
      if (result.status === "success") { toast(`${row.value}: ${result.message ?? "Settlement posted."}`); setAmountText(""); setRemark(""); setRemarkOpen(false); router.refresh(); }
      else toast(result.message ?? "The settlement could not be posted.", "error");
    });
  }

  return (
    <tr className={`border-t hover:bg-[#fafbfc] ${hidden ? "hidden" : ""}`}>
      <td className="px-3 py-1.5 font-mono font-semibold">{row.value}</td>
      <td className="px-3 py-1.5">{row.type === "SUB_AGENT" ? "Sub Agent" : "Agent"}</td>
      <td className="px-3 py-1.5">{row.siteName}</td>
      <td className="px-3 py-1.5">{row.companyName}</td>
      <td className="px-3 py-1.5">{row.agentName}</td>
      <td className="px-3 py-1.5 text-right font-mono">
        {row.parts ? row.parts.map((part) => <div key={part.name}><span className="text-[#647386]">{part.percent.toFixed(2)}%</span>{valid ? <span className="ml-2 font-semibold text-[#10233f]">{money(Math.round(amount * part.percent) / 100 || 0)}</span> : null}</div>) : <>
        <span className="text-[#647386]">{row.appliedPercent.toFixed(2)}%</span>
        {share !== null ? <span className="ml-2 font-semibold text-[#10233f]">{money(share)}</span> : null}</>}
        {commission ? <div className="text-[10px] font-semibold text-[#8a6012]">CM {money(Math.round(commission))}</div> : null}
      </td>
      <td className="px-3 py-1.5">
        <form autoComplete="off" onSubmit={submit} className="flex items-center justify-end gap-1.5">
          <input type="number" step="0.01" inputMode="decimal" autoComplete="off" aria-label={`Settlement amount for ${row.value}`} value={amountText} onChange={(event) => setAmountText(event.target.value)} disabled={pending} className="h-7 w-32 rounded-full border border-[#d5dbe6] bg-white px-3 text-right font-mono text-xs outline-none focus:border-[#3b5fd4]" />
          {remarkOpen ? <>
            <input autoComplete="off" autoFocus aria-label={`Remark for ${row.value}`} placeholder={`Settlement ${row.value}`} value={remark} maxLength={500} onChange={(event) => setRemark(event.target.value.toUpperCase())} disabled={pending} className="h-7 w-44 rounded-full border border-[#d5dbe6] bg-white px-3 text-xs outline-none focus:border-[#3b5fd4]" />
            <Button type="button" size="xs" iconOnly icon={X} variant="secondary" aria-label="Clear remark" title="Clear remark" onClick={() => { setRemark(""); setRemarkOpen(false); }} className="!size-6 [&_svg]:!size-3" />
          </> : null}
          <Button type="button" size="xs" iconOnly icon={MessageSquare} variant="secondary" aria-label={`Remark for ${row.value}`} aria-expanded={remarkOpen} title="Remark" onClick={() => setRemarkOpen(!remarkOpen)} className={`!size-6 [&_svg]:!size-3 ${remark.trim() ? "!text-[#8a6012]" : ""}`} />
          <Button type="submit" size="xs" iconOnly icon={Check} loading={pending} aria-label={`Post settlement for ${row.value}`} title="Post settlement" disabled={!valid || pending} className="!size-6 !bg-[#ffc107] !text-[#111] !ring-0 hover:!brightness-110 [&_svg]:!size-3" />
        </form>
      </td>
    </tr>
  );
}

export function SettlementSheet({ rows }: { rows: SheetRow[] }) {
  const [filters, setFilters] = useState<FilterValues>({});
  const options = useMemo(() => {
    const pick = (values: string[]) => [...new Set(values.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((value) => ({ value, label: value }));
    return { companies: pick(rows.map((row) => row.companyName)), sites: pick(rows.map((row) => row.siteName)), agents: pick(rows.flatMap((row) => row.parts ? row.parts.map((part) => part.name) : row.agentName.split(/,\s*/).map((name) => name.replace(/\s+[\d.]+%.*$/, "").trim()))) };
  }, [rows]);
  const term = (filters.q ?? "").toLowerCase();
  const visible = rows.filter((row) => (!term || [row.value, row.companyName, row.siteName, row.agentName].join(" ").toLowerCase().includes(term))
    && (!filters.company || row.companyName === filters.company)
    && (!filters.site || row.siteName === filters.site)
    && (!filters.type || row.type === filters.type)
    && (!filters.agent || row.agentName.toLowerCase().includes(filters.agent.toLowerCase()) || Boolean(row.parts?.some((part) => part.name === filters.agent))));
  return (
    <section className="mt-3 overflow-hidden rounded-lg border bg-white">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-1.5"><span className="font-mono text-[11px] text-[#647386]">{visible.length === rows.length ? `${rows.length} IDs` : `${visible.length} of ${rows.length} IDs`}</span><SmartFilter values={filters} onApply={setFilters} label="Filter IDs to settle" fields={[{ name: "q", label: "Search", type: "search", section: "Search", placeholder: "ID, company, site or agent" }, { name: "company", label: "Company", type: "select", section: "Who", options: options.companies }, { name: "agent", label: "Agent", type: "select", section: "Who", options: options.agents }, { name: "site", label: "Site", type: "select", section: "Who", options: options.sites }, { name: "type", label: "Type", type: "select", section: "Who", options: [{ value: "AGENT", label: "Agent" }, { value: "SUB_AGENT", label: "Sub Agent" }] }]} /></div>
      <div className="overflow-x-auto">
        <table data-nofilter className="w-full min-w-[820px] text-left text-xs">
          <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">ID</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Site</th><th className="px-3 py-2">Company</th><th className="px-3 py-2">Agent</th><th className="px-3 py-2 text-right">Agent share</th><th className="px-3 py-2 text-right">Settlement amount</th></tr></thead>
          <tbody>{rows.map((row) => <Row key={row.id} row={row} hidden={!visible.includes(row)} />)}</tbody>
        </table>
      </div>
      {!rows.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No IDs with an agent yet.</p> : rows.length && !visible.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No IDs match the filter.</p> : null}
    </section>
  );
}
