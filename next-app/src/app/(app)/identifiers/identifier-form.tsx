"use client";

import { useModalAction } from "@/components/ui/use-modal-action";
import { useState } from "react";
import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { FormFooter } from "@/components/ui/form-footer";
import { modalField, modalLabel } from "@/components/ui/form-styles";
import type { ActionState } from "@/lib/actions/types";
import { createIdentifierAction } from "./actions";
import { emptyAgentRow, IdentifierAgentRows, rowsMatchingAgents, splitTotal, type AgentSplitRow } from "./identifier-agent-rows";

interface SiteOption { id: string; name: string }
interface CompanyOption { id: string; name: string; agents: { id: string; name: string; type?: "AGENT" | "SUB_AGENT" }[] }

function personType(agent: { type?: "AGENT" | "SUB_AGENT" } | undefined): "AGENT" | "SUB_AGENT" {
  return agent?.type === "SUB_AGENT" ? "SUB_AGENT" : "AGENT";
}

export function IdentifierForm({ sites, companies }: { sites: SiteOption[]; companies: CompanyOption[] }) {
  const [state, action, pending] = useModalAction(createIdentifierAction, {} as ActionState);
  const [siteId, setSiteId] = useState("");
  const [companyId, setCompanyId] = useState("");
  const [agentRows, setAgentRows] = useState<AgentSplitRow[]>([emptyAgentRow()]);
  const company = companies.find((option) => option.id === companyId);
  const companyAgents = company?.agents ?? [];
  const firstSelected = companyAgents.find((agent) => agent.id === agentRows.find((row) => row.agentId)?.agentId);
  // Type is not asked: it follows the first selected person (sub-agent person → sub-agent ID).
  const type = personType(firstSelected);
  const agentsForType = firstSelected ? companyAgents.filter((agent) => personType(agent) === type) : companyAgents;
  const agentsOk = splitTotal(agentRows);
  function applyRows(next: AgentSplitRow[], agents: { id: string; type?: "AGENT" | "SUB_AGENT" }[]) {
    const first = agents.find((agent) => agent.id === next.find((row) => row.agentId)?.agentId);
    const allowed = first ? agents.filter((agent) => personType(agent) === personType(first)) : agents;
    setAgentRows(rowsMatchingAgents(next, allowed));
  }
  function changeCompany(next: string) {
    setCompanyId(next);
    applyRows(agentRows, companies.find((option) => option.id === next)?.agents ?? []);
  }
  return (
    <form action={action} className="text-xs">
      <div className="grid grid-cols-2" style={{ columnGap: 16, rowGap: 8 }}>
        <label className={modalLabel}>ID name<Input name="value" className={modalField} required /></label>
        <label className={modalLabel}>Site<Select name="siteId" className={modalField} value={siteId} required onChange={(event) => setSiteId(event.target.value)}><option value="">None</option>{sites.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</Select></label>
        <label className={modalLabel}>Company<Select name="companyId" className={modalField} value={companyId} onChange={(event) => changeCompany(event.target.value)}><option value="">None</option>{companies.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}</Select></label>
        <IdentifierAgentRows agents={agentsForType} rows={agentRows} onChange={(rows) => applyRows(rows, companyAgents)} type={type} />
      </div>
      {state.message ? <p className={`mt-2 text-xs ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null}
      <FormFooter className="!mt-2"><Button type="submit" disabled={pending || !agentsOk.complete}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Create ID"}</Button></FormFooter>
    </form>
  );
}
