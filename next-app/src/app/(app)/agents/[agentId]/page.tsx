import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";

import { FormModal } from "@/components/ui/form-modal";
import { StatusBadge } from "@/components/ui/status-badge";
import { Tabs } from "@/components/ui/tabs";
import { companyIdsWithCapability, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { UNASSIGNED_ID_CLASS } from "@/lib/company-type";
import { agentCompanyIdentifiers, agentIdentifierBalances } from "@/lib/services/agent-scope-report";
import { AgentWhatsAppReportButton } from "./agent-whatsapp-report-button";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { signedSettlementTotals } from "@/lib/services/settlement-summary";
import { LinkButton } from "@/components/ui/button";
import { EditAgentForm } from "../edit-agent-form";
import { ArrowLeft } from "lucide-react";
import { whole, balanceTone, dayStamp } from "@/lib/format";

export const metadata: Metadata = { title: "Agent" };

const money = (value: { toFixed: (digits: number) => string } | number) => Number(typeof value === "number" ? value : whole(value)).toLocaleString(undefined, { maximumFractionDigits: 0, signDisplay: "negative" });
const pct = (value: { toString: () => string } | number) => `${Number(value.toString()).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;

const tabs = [
  ["balances", "Company Balances"],
  ["ids", "IDs"],
  ["activity", "Recent Ledger Activities"],
] as const;

export default async function AgentDetailPage({ params, searchParams }: { params: Promise<{ agentId: string }>; searchParams: Promise<{ tab?: string }> }) {
  await requirePermission("agents.read");
  const session = await requireSession();
  const { agentId } = await params;
  const query = await searchParams;
  const tab = tabs.some(([key]) => key === query.tab) ? query.tab! : "balances";
  if (!z.string().uuid().safeParse(agentId).success) notFound();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const accessFilter = superAdmin ? {} : { userAccess: { some: { userId: session.userId } } };
  const agent = await db.agent.findFirst({
    where: { id: agentId, deletedAt: null, companies: { some: { removedAt: null, company: accessFilter } } },
    include: {
      companies: { where: { removedAt: null, company: accessFilter }, include: { company: { select: { id: true, name: true, currency: true, companyType: true } } }, orderBy: { company: { name: "asc" } } },
    },
  });
  if (!agent) notFound();
  const companyIds = agent.companies.map((link) => link.companyId);
  // Ledger activity and settlement totals follow the per-company view toggles (a Custom grant without entries / settlements view must not see them here).
  const [entryViewScope, settlementViewScope] = await Promise.all([companyIdsWithCapability("entries_view"), companyIdsWithCapability("settlements_view")]);
  const entryViewIds = entryViewScope === null ? companyIds : companyIds.filter((id) => entryViewScope.includes(id));
  const settlementViewIds = settlementViewScope === null ? companyIds : companyIds.filter((id) => settlementViewScope.includes(id));
  // WhatsApp report icons need the same rights as the entries-page send (the role's "Send WhatsApp reports" toggle + ledger.read; each company's grant is checked per row/send).
  // Per-company toggles decide what each row offers: WhatsApp send needs Send WhatsApp + Entries view there, Edit needs Agents: Edit on one of the agent's companies.
  const sendScope = await companyIdsWithCapability("reports_send");
  const roleSend = (await hasPermission("reports.whatsapp")) && (await hasPermission("ledger.read"));
  const canSendIn = (companyId: string) => roleSend && (sendScope === null || sendScope.includes(companyId)) && (entryViewScope === null || entryViewScope.includes(companyId));
  const canSend = roleSend && companyIds.some(canSendIn);
  const editScope = await companyIdsWithCapability("agents_edit");
  const canUpdate = editScope === null || companyIds.some((id) => editScope.includes(id));
  const assignableCompanies = canUpdate ? await db.company.findMany({ where: { deletedAt: null, status: "ACTIVE", ...accessFilter, ...(editScope === null ? {} : { id: { in: editScope } }) }, orderBy: { name: "asc" }, select: { id: true, name: true } }) : [];
  // Each company row lists the agent's IDs there: assigned in the normal colour, no-longer-held IDs in red ("[ID]").
  const idsByCompany = tab === "balances" ? await agentCompanyIdentifiers(agentId, companyIds) : new Map<string, { id: string; value: string; assigned: boolean }[]>();
  // Self companies show each ID's balance (one grouped query for all of them); WhatsApp companies only have the company balance.
  const selfCompanyIds = agent.companies.filter((link) => link.company.companyType === "SELF").map((link) => link.companyId);
  const idBalances = tab === "balances" && selfCompanyIds.length ? await agentIdentifierBalances(agentId, selfCompanyIds) : new Map<string, number>();
  // IDs: the agent's own IDs plus any ID where the agent is on the current assignment set (multi-agent / sub-agent rows).
  const [identifiers, lines, settlementSum] = await Promise.all([
    db.agentIdentifier.findMany({
      where: { deletedAt: null, company: accessFilter, OR: [{ agentId }, { agentAssignments: { some: { agentId, effectiveTo: null } } }] },
      include: { company: { select: { id: true, name: true } }, site: { select: { id: true, name: true } }, agentAssignments: { where: { agentId, effectiveTo: null }, orderBy: { position: "asc" } } },
      orderBy: { value: "asc" },
    }),
    tab === "activity" ? db.ledgerEntryLine.findMany({ where: { agentId, companyId: { in: entryViewIds }, entry: { deletedAt: null } }, include: { company: { select: { name: true } }, entry: { select: { entryDate: true, createdAt: true, entryType: true, remarks: true } } }, orderBy: [{ entry: { entryDate: "desc" } }, { createdAt: "desc" }, { sequence: "desc" }], take: 50 }) : Promise.resolve([]),
    signedSettlementTotals({ agentId, companyId: { in: settlementViewIds } }),
  ]);
  const total = agent.companies.reduce((sum, link) => sum + Number(link.currentBalance), 0);
  const th = "px-3 py-2";
  const thead = "bg-[#fff4d7] text-[#59400f]";
  return (
    <>
      <div className="mb-3 flex min-h-9 items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <LinkButton href="/agents" variant="secondary" icon={ArrowLeft} className="shrink-0">All agents</LinkButton>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="min-w-0 truncate text-base font-bold tracking-[-0.01em] text-[#0d1a2c] sm:text-lg">{agent.name}</h1>
              {canUpdate ? <FormModal compact size="md" trigger={`Edit ${agent.name}`} title={`Edit ${agent.name}`} triggerClassName="!size-7"><EditAgentForm canAssign={canUpdate} assignableCompanies={assignableCompanies.filter((company) => !agent.companies.some((link) => link.companyId === company.id))} agent={{ id: agent.id, name: agent.name, phone: agent.phone, email: agent.email, assignments: agent.companies.map((link) => ({ companyId: link.companyId, companyName: link.company.name, balance: link.currentBalance.toString() })) }} /></FormModal> : null}
            </div>
            {agent.phone || agent.email ? <p className="mt-0.5 text-xs text-[#647386]">{[agent.phone, agent.email].filter(Boolean).join(" · ")}</p> : null}
          </div>
        </div>
        <StatusBadge tone={agent.status === "ACTIVE" ? "success" : "neutral"}>{agent.status}</StatusBadge>
      </div>
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {([["Companies", String(agent.companies.length)], ["IDs", String(identifiers.length)], ["Total coin balance", money(total)], ["Settlements posted", String(settlementSum.count)], ["Net agent share", money(settlementSum.agentShare)]] as const).map(([label, value]) => <div key={label} className="min-w-0 rounded-lg border bg-white px-3 py-2"><div className="truncate text-[11px] font-bold uppercase tracking-wide text-[#647386]">{label}</div><div className="mt-0.5 truncate font-mono text-sm font-bold text-[#0d1a2c]">{value}</div></div>)}
      </div>
      <Tabs className="mb-3" label="Agent sections" active={tab} minTabWidth={150} items={tabs.map(([key, label]) => ({ key, label, href: `/agents/${agentId}?tab=${key}` }))} />
      {tab === "balances" ? <section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table className="w-full min-w-[560px] text-left text-xs"><thead className={thead}><tr><th className={th}>Company</th><th className={`${th} text-right`}>Closing balance</th><th className={`${th} text-right`}>Ledger</th>{canSend ? <th className={`${th} w-10 text-center`}><AgentWhatsAppReportButton kind="companies" agentId={agentId} agentName={agent.name} /></th> : null}</tr></thead><tbody>{agent.companies.map((link) => <tr key={link.companyId} className="border-t"><td className="px-3 py-2 font-semibold"><Link prefetch={false} className="text-[#8a6012] hover:underline" href={`/companies/${link.companyId}?agent=${agentId}`}>{link.company.name}</Link>{(idsByCompany.get(link.companyId) ?? []).length ? link.company.companyType === "SELF" ? <div className="mt-1 grid gap-1 font-mono text-[11px] font-normal">{(idsByCompany.get(link.companyId) ?? []).map((id) => <div key={id.id} className="flex items-center gap-1.5">{id.assigned ? <span>{id.value}</span> : <span className={UNASSIGNED_ID_CLASS} title="No longer assigned to this agent">[{id.value}]</span>}{canSendIn(link.companyId) ? <AgentWhatsAppReportButton small kind="id" agentId={agentId} agentName={agent.name} companyId={link.companyId} identifierId={id.id} label={id.value} /> : null}<span className={`font-semibold ${balanceTone(idBalances.get(id.id) ?? 0)}`} title="Balance of this ID for the agent">{money(idBalances.get(id.id) ?? 0)}</span></div>)}</div> : <div className="mt-0.5 flex flex-wrap gap-x-2 font-mono text-[11px] font-normal">{(idsByCompany.get(link.companyId) ?? []).map((id) => id.assigned ? <span key={id.id}>{id.value}</span> : <span key={id.id} className={UNASSIGNED_ID_CLASS} title="No longer assigned to this agent">[{id.value}]</span>)}</div> : null}</td><td className={`px-3 py-2 text-right font-mono font-semibold ${balanceTone(link.currentBalance)}`}>{money(link.currentBalance)}</td><td className="px-3 py-2 text-right"><a className="font-semibold text-[#203650] underline" href={`/api/companies/${link.companyId}/ledger/export?agent=${agentId}`}>CSV</a></td>{canSend ? <td className="px-3 py-2 text-center">{canSendIn(link.companyId) ? <AgentWhatsAppReportButton kind="company" agentId={agentId} agentName={agent.name} companyId={link.companyId} label={link.company.name} /> : null}</td> : null}</tr>)}</tbody></table></div>{!agent.companies.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No companies.</p> : null}</section> : null}
      {tab === "ids" ? <section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs"><thead className={thead}><tr><th className={th}>ID</th><th className={th}>Company</th><th className={th}>Site</th><th className={th}>Type</th><th className={`${th} text-right`}>Share %</th><th className={th}>CM</th><th className={th}>Status</th></tr></thead><tbody>{identifiers.map((id) => { const row = id.agentAssignments[0]; const share = row ? row.splitPercentage : id.percentageRate; const cm = row?.commissionMode && row.commissionPercentage != null && Number(row.commissionPercentage) > 0 ? `${row.commissionMode === "OVERALL" ? "Overall" : "Company profit"} ${pct(row.commissionPercentage)}` : ""; return <tr key={id.id} className="border-t"><td className="whitespace-nowrap px-3 py-2 font-mono font-semibold"><Link prefetch={false} className="text-[#8a6012] hover:underline" href={`/identifiers/${id.id}`}>{id.value}</Link></td><td className="px-3 py-2">{id.company?.name ?? "-"}</td><td className="px-3 py-2">{id.site?.name ?? "-"}</td><td className="px-3 py-2">{id.type === "SUB_AGENT" ? "Sub-agent" : "Agent"}</td><td className="px-3 py-2 text-right font-mono">{pct(share)}</td><td className="px-3 py-2">{cm}</td><td className="px-3 py-2"><StatusBadge tone={id.status === "ACTIVE" ? "success" : "neutral"}>{id.status}</StatusBadge></td></tr>; })}</tbody></table></div>{!identifiers.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No IDs.</p> : null}</section> : null}
      {tab === "activity" ? <section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table className="w-full min-w-[760px] text-left text-xs"><thead className={thead}><tr><th className={th}>Date</th><th className={th}>Company</th><th className={th}>Type</th><th className={`${th} text-right`}>Coins</th><th className={`${th} text-right`}>Balance</th><th className={th}>Remarks</th></tr></thead><tbody>{lines.map((line) => <tr key={line.id} className="border-t"><td className="whitespace-nowrap px-3 py-2">{dayStamp(line.entry.entryDate, line.entry.createdAt)}</td><td className="px-3 py-2">{line.company.name}</td><td className="px-3 py-2">{line.entry.entryType.replaceAll("_", " ")}</td><td className="px-3 py-2 text-right font-mono">{money(line.coins)}</td><td className="px-3 py-2 text-right font-mono">{money(line.closingBalance)}</td><td className="px-3 py-2 text-[#647386]">{line.entry.remarks || "-"}</td></tr>)}</tbody></table></div>{!lines.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No ledger activity.</p> : null}</section> : null}
    </>
  );
}
