"use client";

import { Minus, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { modalField, modalLabel } from "@/components/ui/form-styles";

export type CommissionModeValue = "" | "OVERALL" | "COMPANY_PROFIT";
/** cmMode "" = commission (CM) off. */
export type AgentSplitRow = { agentId: string; split: string; cmMode?: CommissionModeValue; cmPct?: string };

export function emptyAgentRow(): AgentSplitRow {
  return { agentId: "", split: "", cmMode: "", cmPct: "" };
}

/** Form row from a saved assignment (keeps its commission). */
export function agentRowFrom(agent: { id: string; splitPercentage: number; commissionMode?: string | null; commissionPercentage?: number | null }): AgentSplitRow {
  const on = (agent.commissionMode === "OVERALL" || agent.commissionMode === "COMPANY_PROFIT") && agent.commissionPercentage != null;
  return { agentId: agent.id, split: String(agent.splitPercentage), cmMode: on ? agent.commissionMode as CommissionModeValue : "", cmPct: on ? String(agent.commissionPercentage) : "" };
}

export const commissionModeOptions = [{ value: "OVERALL", label: "Overall" }, { value: "COMPANY_PROFIT", label: "Co. profit" }] as const;

export const identifierTypeOptions = [{ value: "AGENT", label: "Agent" }, { value: "SUB_AGENT", label: "Sub-agent" }] as const;

export function rowsMatchingAgents(rows: AgentSplitRow[], agents: { id: string }[]): AgentSplitRow[] {
  const allowed = new Set(agents.map((agent) => agent.id));
  const kept = rows.filter((row) => !row.agentId || allowed.has(row.agentId));
  return kept.length ? kept : [emptyAgentRow()];
}


export function splitTotal(rows: AgentSplitRow[]) {
  const filled = rows.filter((row) => row.agentId);
  if (!filled.length) return { hasAgents: false, complete: true, total: 0 };
  const total = Math.round(filled.reduce((sum, row) => sum + Number(row.split || 0), 0) * 10000) / 10000;
  const cmOk = (row: AgentSplitRow) => !row.cmMode || (Number(row.cmPct) > 0 && Number(row.cmPct) <= 100);
  const shareOk = (row: AgentSplitRow) => {
    const share = Number(row.split);
    if (!Number.isFinite(share) || share < 0 || share > 100) return false;
    if (share > 0) return true;
    return Boolean(row.cmMode) && Number(row.cmPct) > 0 && Number(row.cmPct) <= 100;
  };
  const complete = filled.length === rows.length && rows.every((row) => row.agentId && shareOk(row) && cmOk(row)) && total <= 100;
  return { hasAgents: true, complete, total };
}

/** Label for a row: SubAgent IDs with several rows call the first "Primary" and the rest "Secondary". */
export function agentRowLabel(type: "AGENT" | "SUB_AGENT" | undefined, index: number, count: number) {
  if (type !== "SUB_AGENT") return "Agent";
  if (count < 2) return "Sub-agent";
  return index === 0 ? "Primary" : "Secondary";
}

export function subAgentSummary(rows: AgentSplitRow[]) {
  const filled = rows.filter((row) => row.agentId);
  if (filled.length < 2) return null;
  const round = (value: number) => Math.round(value * 10000) / 10000;
  const primary = Number(filled[0].split || 0);
  const secondaries = round(filled.slice(1).reduce((sum, row) => sum + Number(row.split || 0), 0));
  return { primary: round(primary), secondaries, ours: round(100 - primary - secondaries) };
}

export function IdentifierAgentRows({ agents, rows, onChange, type }: { agents: { id: string; name: string }[]; rows: AgentSplitRow[]; onChange: (rows: AgentSplitRow[]) => void; type?: "AGENT" | "SUB_AGENT" }) {
  const summary = splitTotal(rows);
  const multiSub = type === "SUB_AGENT" && rows.length > 1;
  const sub = type === "SUB_AGENT" ? subAgentSummary(rows) : null;
  return (
    <div className="col-span-2">
      {rows.map((row, index) => {
        const update = (patch: Partial<AgentSplitRow>) => onChange(rows.map((item, itemIndex) => itemIndex === index ? { ...item, ...patch } : item));
        const showLabels = index === 0 || multiSub;
        return (
        <div key={index} className="mb-1 flex items-end gap-1">
          <label className={`${modalLabel} w-32 shrink-0`}>
            {showLabels ? agentRowLabel(type, index, rows.length) : <span className="sr-only">Agent</span>}
            <Select name="agentIds" className={modalField} value={row.agentId} onChange={(event) => update({ agentId: event.target.value })}>
              <option value="">None</option>
              {agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </Select>
          </label>
          {index === 0 ? <Button type="button" iconOnly size="xs" icon={Plus} aria-label="Add agent" title="Add agent" className="mb-0 !size-7 shrink-0" onClick={() => onChange([...rows, emptyAgentRow()])} /> : <Button type="button" variant="secondary" iconOnly size="xs" icon={Minus} aria-label="Remove agent" title="Remove agent" className="mb-0 !size-7 shrink-0" onClick={() => onChange(rows.filter((_, itemIndex) => itemIndex !== index))} />}
          <label className={`${modalLabel} w-16 shrink-0`}>
            {showLabels ? "%" : <span className="sr-only">%</span>}
            <Input name="agentSplits" icon={null} className={modalField} type="number" min="0" max="100" step="0.0001" value={row.split} onChange={(event) => update({ split: event.target.value })} />
          </label>
          <input type="hidden" name="agentCommissionModes" value={row.cmMode ?? ""} />
          <input type="hidden" name="agentCommissionPcts" value={row.cmMode ? row.cmPct ?? "" : ""} />
          <button type="button" aria-pressed={Boolean(row.cmMode)} aria-label="Commission" title="Commission" onClick={() => update(row.cmMode ? { cmMode: "", cmPct: "" } : { cmMode: "OVERALL" })}
            className={`mb-0 h-7 shrink-0 rounded-full border px-2 text-[10px] font-bold ${row.cmMode ? "border-[#ffc107] bg-[#ffc107] text-[#111]" : "border-[#d5dbe6] bg-white text-[#647386]"}`}>CM</button>
          {row.cmMode ? <>
            <label className={`${modalLabel} w-24 shrink-0`}>
              {showLabels ? "CM on" : <span className="sr-only">CM on</span>}
              <Select aria-label="Commission on" className={modalField} value={row.cmMode} onChange={(event) => update({ cmMode: event.target.value as CommissionModeValue })}>
                {commissionModeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </Select>
            </label>
            <label className={`${modalLabel} w-16 shrink-0`}>
              {showLabels ? "CM %" : <span className="sr-only">CM %</span>}
              <Input aria-label="Commission %" icon={null} className={modalField} type="number" min="0" max="100" step="0.0001" value={row.cmPct ?? ""} onChange={(event) => update({ cmPct: event.target.value })} />
            </label>
          </> : null}
        </div>
        );
      })}
      {summary.hasAgents ? <p className={`text-[11px] font-semibold ${summary.complete ? "text-[#16794b]" : "text-[#b42318]"}`}>{sub ? `Primary ${sub.primary}% · Secondary ${sub.secondaries}% (paid from our share) · Ours ${sub.ours}% · Total ${summary.total}%` : `${summary.total}%`}</p> : null}
    </div>
  );
}
