import { isUuid } from "@/lib/validation/common";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { LinkButton } from "@/components/ui/button";
import { hasCompanyCapability, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { canSeeSite } from "@/lib/auth/site-group-access";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { payableShare, signedSettlementShare as signedShare } from "@/lib/domain/finance";
import { balanceTone, whole, dayStamp } from "@/lib/format";
import { formatAgentSplits, multiSubAgentShares } from "@/lib/services/identifier-agent-assignment";
import { settlementAgentLines } from "@/lib/services/settlement-agent-lines";
import { settlementRemark } from "@/lib/services/settlement-remarks";
import { IdentifierSettlementBar } from "./settlement-bar";
import { AssignAgentButton, UnassignAgentButton } from "./assign-agent-form";

export const metadata: Metadata = { title: "ID" };

export default async function IdentifierPage({ params }: { params: Promise<{ identifierId: string }> }) {
  await requirePermission("identifiers.read");
  const { identifierId } = await params;
  if (!isUuid(identifierId)) notFound();
  if (!/^[0-9a-f-]{36}$/i.test(identifierId)) notFound();
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const identifier = await db.agentIdentifier.findFirst({
    where: { id: identifierId, deletedAt: null, ...(superAdmin ? {} : { OR: [{ company: { userAccess: { some: { userId: session.userId } } } }, { companyId: null }] }) },
    include: {
      company: { select: { id: true, name: true, uplines: { where: { deletedAt: null, status: "ACTIVE" }, orderBy: { name: "asc" }, select: { id: true, name: true, percentageRate: true } } } },
      site: { select: { name: true } },
      agent: { select: { name: true } },
      agentAssignments: { where: { effectiveTo: null }, include: { agent: { select: { id: true, name: true, type: true } } }, orderBy: [{ effectiveFrom: "asc" }, { position: "asc" }] },
      settlements: { where: { status: "POSTED" }, orderBy: [{ settlementDate: "desc" }, { createdAt: "desc" }], take: 500 },
    },
  });
  if (!identifier) notFound();
  // Per-company grants: settlement history needs settlements_view, the post bar needs settlements_create on this ID's company.
  const canViewSettlements = identifier.companyId ? await hasCompanyCapability(identifier.companyId, "settlements_view") : true;
  if (!canViewSettlements) identifier.settlements = [];
  const canCreate = (await hasPermission("settlements.create")) && (identifier.companyId ? await hasCompanyCapability(identifier.companyId, "settlements_create") : true);
  const canEdit = identifier.companyId ? await hasCompanyCapability(identifier.companyId, "identifiers_edit") : await hasPermission("identifiers.update");
  const companyAgents = identifier.companyId ? (await db.companyAgent.findMany({ where: { companyId: identifier.companyId, removedAt: null }, include: { agent: { select: { id: true, name: true } } }, orderBy: { agent: { name: "asc" } } })).map((row) => row.agent) : [];
  const currentAgents = identifier.agentAssignments.map((row) => ({ id: row.agentId, splitPercentage: Number(row.splitPercentage), name: row.agent.name, commissionMode: row.commissionMode, commissionPercentage: row.commissionPercentage == null ? null : Number(row.commissionPercentage) }));
  const agentLabel = formatAgentSplits(currentAgents);
  const applied = identifier.type === "SUB_AGENT" ? 100 - Number(identifier.percentageRate) : Number(identifier.percentageRate);
  const info: [string, string][] = [["Company", identifier.company?.name ?? "-"], ["Agent", agentLabel], ...(identifier.site && (await canSeeSite(identifier.siteId!)) ? [["Site", identifier.site.name] as [string, string]] : []), ["Type", identifier.type === "SUB_AGENT" ? "Sub-agent" : "Agent"], ...(identifier.type === "SUB_AGENT" ? [["Sub-agent %", `${Number(identifier.percentageRate).toFixed(2)}%`], ["Our %", `${applied.toFixed(2)}%`]] as [string, string][] : [["Agent %", `${applied.toFixed(2)}%`]] as [string, string][])];
  const canPost = canCreate && identifier.status === "ACTIVE" && identifier.company && currentAgents.length > 0;
  // Multi sub-agent settlements show each sub-agent's own % of the total and own share, one per line.
  const agentLines = await settlementAgentLines(identifier.settlements.map((settlement) => settlement.id));
  const partsFor = (settlement: (typeof identifier.settlements)[number]) => multiSubAgentShares(identifier.type, settlement.amount.toString(), agentLines.get(settlement.id) ?? [], { name: identifier.agent?.name ?? "-", agentPercentage: settlement.agentPercentage });
  return <>
    <PageHeader title={identifier.value} actions={<><LinkButton href="/identifiers" iconOnly icon={ArrowLeft} aria-label="Back to IDs" title="Back to IDs" className="!size-7 [&_svg]:!size-3.5" /><StatusBadge tone={identifier.status === "ACTIVE" ? "success" : "neutral"}>{identifier.status}</StatusBadge>{canEdit && identifier.companyId ? <span className="[&_button]:!size-7 [&_button_svg]:!size-3.5"><AssignAgentButton identifierId={identifier.id} identifierValue={identifier.value} type={identifier.type} agents={companyAgents} current={currentAgents} /></span> : null}{canEdit && currentAgents.length ? <UnassignAgentButton identifierId={identifier.id} identifierValue={identifier.value} agentName={agentLabel} /> : null}</>} />
    <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {info.map(([label, value]) => <div key={label} className="rounded-lg border bg-white px-3 py-2"><p className="text-[10px] font-bold uppercase tracking-wide text-[#647386]">{label}</p><p className="mt-0.5 truncate text-sm font-semibold">{value}</p></div>)}
      <div className="rounded-lg border bg-white px-3 py-2"><p className="text-[10px] font-bold uppercase tracking-wide text-[#647386]">Balance</p><p className={`mt-0.5 font-mono text-sm font-semibold ${balanceTone(identifier.currentBalance)}`}>{Number(whole(identifier.currentBalance)).toLocaleString()}</p></div>
    </div>
    {canViewSettlements ? <section className="overflow-hidden rounded-lg border bg-white">
      <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Settlements ({identifier.settlements.length})</h2></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[820px] text-left text-xs"><thead className="bg-[#ffeebb] text-[#152235]"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Remarks</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2 text-right">Agent %</th><th className="px-3 py-2 text-right">Agent share</th><th className="px-3 py-2 text-right">Upline share</th><th className="px-3 py-2 text-right">Company share</th><th className="px-3 py-2">Status</th></tr></thead>
      <tbody>{identifier.settlements.map((settlement) => <tr key={settlement.id} className={`cursor-default border-t border-white hover:brightness-95 ${settlement.status !== "POSTED" ? "bg-[#ff5722] text-black" : Number(settlement.amount) < 0 ? "bg-[#f8d7da]" : "bg-[#fff3cd]"}`}><td className="px-3 py-2">{dayStamp(settlement.settlementDate, settlement.createdAt)}</td><td className="px-3 py-2">{settlementRemark(settlement.remarks, identifier.value)}</td><td className="px-3 py-2 text-right font-mono font-semibold">{whole(settlement.amount)}</td><td className="px-3 py-2 text-right font-mono">{partsFor(settlement) ? partsFor(settlement)!.map((part) => <div key={part.name}>{part.name} {part.percent.toFixed(2)}%</div>) : `${settlement.agentPercentage.toFixed(2)}%`}</td><td className="px-3 py-2 text-right font-mono">{partsFor(settlement) ? partsFor(settlement)!.map((part) => <div key={part.name}>{whole(part.share)}</div>) : whole(signedShare(settlement.amount, settlement.agentShare))}</td><td className="px-3 py-2 text-right font-mono">{whole(payableShare(settlement.amount, settlement.uplineShare))}</td><td className="px-3 py-2 text-right font-mono">{whole(signedShare(settlement.amount, settlement.companyShare))}{Number(settlement.commission) ? <div className="text-[10px] font-semibold text-[#8a6012]">CM {whole(settlement.commission)}</div> : null}</td><td className="px-3 py-2"><StatusBadge tone={settlement.status === "POSTED" ? "success" : "danger"}>{settlement.status}</StatusBadge></td></tr>)}</tbody></table></div>
      {!identifier.settlements.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No settlements yet.</p> : null}
    </section> : null}
    {canPost && identifier.company ? <IdentifierSettlementBar companyId={identifier.company.id} identifierId={identifier.id} uplines={identifier.company.uplines.map((upline) => ({ id: upline.id, name: upline.name, percentageRate: upline.percentageRate.toString() }))} /> : null}
  </>;
}
