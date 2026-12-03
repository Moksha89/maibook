import { isUuid } from "@/lib/validation/common";
import { FileImage, FileSpreadsheet, FileText, ReceiptIndianRupee } from "lucide-react";
import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { LinkButton } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-button";
import { FormModal } from "@/components/ui/form-modal";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { companyIdsWithCapability, fullAccessCompanyIds, hasCompanyCapability, hasPermission, requireCompanyAccess, requirePermission } from "@/lib/auth/permissions";
import { employeePartnersHidden } from "@/lib/auth/site-group-access";
import { db } from "@/lib/db";
import { requireSession } from "@/lib/auth/session";
import { signedSettlementTotals } from "@/lib/services/settlement-summary";
import { singleCompanyPnl } from "@/lib/services/expenses";
import { AgentForm } from "../../agents/agent-form";
import { EditCompanyForm } from "../edit-company-form";
import { unassignShareholderAction, deleteUplineAction, setUplineStatusAction } from "./actions";
import { EditShareholderForm, EditUplineForm, ManualUplineEntryForm, AssignShareholderForm, UplineForm } from "./workspace-forms";
import { Tabs } from "@/components/ui/tabs";
import { Pagination } from "@/components/ui/pagination";
import { EntryScopeTabs } from "@/components/ui/entry-scope-tabs";
import { QuickEntryBar } from "../../ledger/quick-entry-bar";
import { EntryRow } from "../../ledger/entry-row";
import { ledgerCounterpartyName } from "@/lib/ledger/counterparty-name";
import { whole, balanceTone, dayStamp } from "@/lib/format";
import { pageRows } from "@/lib/paging";
import { CompanyReportLinks } from "../report-links";
import { AgentExportButton } from "./agent-export-button";
import { AgentWhatsAppButton } from "./agent-whatsapp-button";
import { UNASSIGNED_ID_CLASS, companyInterface, companyTypeLabel, filteredRunningBalances, sidebarAgentRows, type SidebarAssignment } from "@/lib/company-type";
import { Prisma } from "@prisma/client";

export const metadata: Metadata = { title: "Company workspace" };


const tabs = [
  ["entries", "Entries"],
  ["settings", "Settings"],
  ["shareholders", "Shareholders"],
] as const;

export default async function CompanyWorkspacePage({ params, searchParams }: { params: Promise<{ companyId: string }>; searchParams: Promise<{ tab?: string; agent?: string; identifier?: string; deleted?: string; page?: string }> }) {
  await requirePermission("companies.read");
  const { companyId } = await params;
  if (!isUuid(companyId)) notFound();
  await requireCompanyAccess(companyId, "READ");
  const query = await searchParams;
  const tab = tabs.some(([key]) => key === query.tab) ? query.tab! : "entries";
  // Per-company grants (company_access.permissions): what this user may see and do in THIS company.
  const [canViewEntries, canViewSettlements, canViewReports, canCreateReports, entryEditIds, entryDeleteIds, entryCreateIds] = await Promise.all([
    hasCompanyCapability(companyId, "entries_view"), hasCompanyCapability(companyId, "settlements_view"), hasCompanyCapability(companyId, "reports_view"), hasCompanyCapability(companyId, "reports_send"),
    companyIdsWithCapability("entries_edit"), companyIdsWithCapability("entries_delete"), companyIdsWithCapability("entries_create"),
  ]);
  if (tab === "entries" && !canViewEntries) {
    const restricted = await db.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { name: true } });
    if (!restricted) notFound();
    return <><PageHeader title={restricted.name} /><Tabs label="Company sections" active={tab} items={tabs.map(([key, label]) => ({ key, label, href: `/companies/${companyId}?tab=${key}` }))} /><section className="mt-3 rounded-lg border bg-white p-6 text-center text-xs text-[#647386]">You don&apos;t have access to the entries of this company.</section></>;
  }
  const [company, roleManageUplines, roleManageShareholders, roleEditCompany, roleEditUplines, roleDeleteUplines, roleEditShareholders, roleDeleteShareholders, roleCreateAgents, roleReadExpenses, agentNames, uplineEntries, roleDeleteExpenses, grantCompanyEdit, grantAgentCreate, fullIds, grantExpenseDelete] = await Promise.all([
    db.company.findFirst({ where: { id: companyId, deletedAt: null }, include: { agents: { where: { removedAt: null }, include: { agent: true }, orderBy: { agent: { name: "asc" } } }, uplines: { where: { deletedAt: null }, orderBy: { name: "asc" }, include: { entries: { orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], take: 30 } } }, uplineGroups: { include: { members: { include: { upline: { select: { name: true } } } } }, orderBy: { name: "asc" } }, shareholders: { where: { deletedAt: null }, orderBy: { name: "asc" }, include: { entries: { orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], take: 20 } } } } }),
    hasPermission("uplines.create"),
    hasPermission("shareholders.create"),
    hasPermission("companies.update"),
    hasPermission("uplines.update"),
    hasPermission("uplines.delete"),
    hasPermission("shareholders.update"),
    hasPermission("shareholders.delete"),
    hasPermission("agents.create"),
    hasPermission("expenses.read"),
    db.agent.findMany({ where: { deletedAt: null }, select: { name: true }, orderBy: { name: "asc" }, take: 1000 }),
    db.uplineEntry.findMany({ where: { companyId, deletedAt: null }, include: { upline: { select: { name: true } } }, orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }], take: 100 }),
    hasPermission("expenses.delete"),
    hasCompanyCapability(companyId, "company_edit"),
    hasCompanyCapability(companyId, "agents_create"),
    fullAccessCompanyIds(),
    hasCompanyCapability(companyId, "expenses_delete"),
  ]);
  // Buttons only where the server would accept the action: uplines / shareholders need FULL access to this company, company edit and Add agent their own grant toggles.
  const fullHere = fullIds === null || fullIds.includes(companyId);
  const canManageUplines = roleManageUplines && fullHere, canManageShareholders = roleManageShareholders && fullHere;
  const canEditUplines = roleEditUplines && fullHere, canDeleteUplines = roleDeleteUplines && fullHere;
  const canEditShareholders = roleEditShareholders && fullHere, canDeleteShareholders = roleDeleteShareholders && fullHere;
  const canEditCompany = roleEditCompany && grantCompanyEdit;
  const canCreateAgents = roleCreateAgents && grantAgentCreate;
  const canReadExpenses = roleReadExpenses || (roleDeleteExpenses && grantExpenseDelete);
  if (!company) notFound();
  const selectedAgent = query.agent ?? company.agents[0]?.agent.id;
  // Both company types render the standard (WhatsApp) page today; branch on companyInterface() to plug in a Self view later.
  void companyInterface(company.companyType);
  // Self companies label sidebar agents "NAME (ID NAME)", one row per agent–ID pair under this company. Past pairs (closed assignments and
  // IDs the agent posted settlements on) stay listed after the ID is unassigned or moved, flagged so the ID shows in red with "[NEW AGENT]".
  const isSelf = company.companyType === "SELF";
  const [assignmentRows, settlementPairs] = isSelf ? await Promise.all([
    db.identifierAgentAssignment.findMany({ where: { identifier: { companyId, deletedAt: null } }, select: { agentId: true, identifierId: true, effectiveTo: true, agent: { select: { name: true } }, identifier: { select: { value: true } } }, orderBy: [{ effectiveFrom: "asc" }, { position: "asc" }] }),
    db.settlement.findMany({ where: { companyId, identifier: { deletedAt: null } }, distinct: ["agentId", "identifierId"], select: { agentId: true, identifierId: true, agent: { select: { name: true } }, identifier: { select: { value: true } } } }),
  ]) : [[], []];
  const sidebarAssignments: SidebarAssignment[] = [
    ...assignmentRows.map((row) => ({ agentId: row.agentId, identifierId: row.identifierId, identifierName: row.identifier.value, agentName: row.agent.name, open: row.effectiveTo === null })),
    ...settlementPairs.map((row) => ({ agentId: row.agentId, identifierId: row.identifierId, identifierName: row.identifier.value, agentName: row.agent.name, open: false })),
  ];
  const sidebarRows = sidebarAgentRows(company.companyType, company.agents.map(({ agent }) => ({ id: agent.id, name: agent.name })), sidebarAssignments);
  // Self: a sidebar row is one agent + one ID; ?identifier= limits the ledger to that ID's settlement and commission entries.
  const selectedRow = company.companyType === "SELF" ? (sidebarRows.find((row) => row.agentId === selectedAgent && row.identifierId && row.identifierId === query.identifier) ?? (query.identifier === undefined ? sidebarRows.find((row) => row.agentId === selectedAgent && !row.identifierId) : undefined)) : undefined;
  const selectedIdentifier = selectedRow?.identifierId ?? undefined;
  const identifierSettlementIds = selectedIdentifier ? (await db.settlement.findMany({ where: { companyId, identifierId: selectedIdentifier }, select: { id: true } })).map((row) => row.id) : [];
  const selectedAgentName = selectedAgent ? company.agents.find(({ agent }) => agent.id === selectedAgent)?.agent.name ?? "" : "";
  const [balanceSum, settlementSum, shareholderSum, pnl] = await Promise.all([
    db.companyAgent.aggregate({ where: { companyId, removedAt: null }, _sum: { currentBalance: true } }),
    signedSettlementTotals({ companyId }),
    db.shareholder.aggregate({ where: { companyId, deletedAt: null }, _sum: { currentBalance: true } }),
    singleCompanyPnl(companyId),
  ]);
  const closingBalanceAll = Number((selectedAgent ? company.agents.find(({ agent }) => agent.id === selectedAgent)?.currentBalance : balanceSum._sum.currentBalance) ?? 0);
  const money = (value: unknown) => Number(value ?? 0).toLocaleString(undefined, { maximumFractionDigits: 0, signDisplay: "negative" });
  const summaryAll: [string, string][] = [["Agents", String(company.agents.length)], ["Agent coin balance", money(balanceSum._sum.currentBalance)], ["Settlements posted", String(settlementSum.count)], ["Company profit (net)", money(settlementSum.companyShare)], ["Expenses", money(pnl.expenses)], ["Final PNL", money(pnl.finalPnl)], ["Agent share (net)", money(settlementSum.agentShare)], ["Upline share (net)", money(settlementSum.uplineShare)], ["Shareholder balances", money(shareholderSum._sum.currentBalance)]];
  const settlementSummaryLabels = new Set(["Settlements posted", "Company profit (net)", "Agent share (net)", "Upline share (net)"]);
  const summary = summaryAll.filter(([label]) => canViewSettlements || !settlementSummaryLabels.has(label));
  const showDeleted = query.deleted === "1";
  const entries = await db.ledgerEntryLine.findMany({ where: { companyId, ...(selectedAgent ? { agentId: selectedAgent } : {}), entry: { deletedAt: showDeleted ? { not: null } : null, ...(canViewSettlements ? {} : { AND: [{ OR: [{ sourceEntity: null }, { sourceEntity: { notIn: ["Settlement", "SettlementCommission"] } }] }] }), ...(selectedIdentifier ? { sourceEntity: { in: ["Settlement", "SettlementCommission"] }, sourceId: { in: identifierSettlementIds } } : {}) } }, include: { agent: { select: { name: true } }, entry: { select: { entryDate: true, createdAt: true, remarks: true, entryType: true, sourceEntity: true, sourceId: true, deletedAt: true, lines: { select: { id: true, agentId: true, agent: { select: { name: true } } }, orderBy: { sequence: "asc" } } } } }, orderBy: [{ entry: { entryDate: "desc" } }, { createdAt: "desc" }] });
  // For one ID, opening/closing balances are recomputed over that ID's lines only.
  const identifierBalances = selectedIdentifier ? filteredRunningBalances([...entries].reverse().map((line) => ({ id: line.id, openingBalance: Number(line.openingBalance), closingBalance: Number(line.closingBalance), deleted: Boolean(line.entry.deletedAt) }))) : null;
  if (identifierBalances) for (const line of entries) { const value = identifierBalances.byLine.get(line.id); if (value) { line.openingBalance = new Prisma.Decimal(value.opening); line.closingBalance = new Prisma.Decimal(value.closing); } }
  const pagedEntries = pageRows(entries, query.page);
  const closingBalance = identifierBalances ? identifierBalances.closing : closingBalanceAll;
  const modifiedEntryIds = new Set((entries.length ? await db.auditLog.findMany({ where: { entityType: "LedgerEntry", action: { in: ["ledger.transfer.update", "ledger.manual.update"] }, entityId: { in: [...new Set(entries.map((line) => line.entryId))] } }, select: { entityId: true } }) : []).map((log) => log.entityId));
  const counterpartyOf = (line: (typeof entries)[number]) => ledgerCounterpartyName(line, line.entry.lines, line.entry.entryType, company.name, line.entry.sourceEntity);
  const canSendWhatsApp = tab === "entries" && canCreateReports;
  const canCreateEntry = (await hasPermission("ledger.create")) && Boolean(entryCreateIds === null || entryCreateIds.includes(companyId));
  const canEditEntry = (await hasPermission("ledger.update")) && Boolean(entryEditIds === null || entryEditIds.includes(companyId));
  const canDeleteEntry = (await hasPermission("ledger.delete")) && Boolean(entryDeleteIds === null || entryDeleteIds.includes(companyId));
  // The entry bar shows for any of create / modify / delete (it greys out the parts the grant doesn't allow).
  const canPostEntries = tab === "entries" && company.status === "ACTIVE" && (canCreateEntry || canEditEntry || canDeleteEntry);
  const remarkRows = canPostEntries ? await db.ledgerEntry.findMany({ where: { companyId, deletedAt: null, remarks: { not: null } }, select: { remarks: true }, orderBy: { createdAt: "desc" }, take: 1000 }) : [];
  const sessionForCompanies = canPostEntries ? await requireSession() : null;
  const allEntryCompanies = canPostEntries ? await db.company.findMany({ where: { deletedAt: null, status: "ACTIVE", ...(sessionForCompanies && entryCreateIds !== null ? { id: { in: [...new Set([...entryCreateIds, ...(entryEditIds ?? []), ...(entryDeleteIds ?? []), companyId])] } } : {}) }, include: { agents: { where: { removedAt: null }, include: { agent: { select: { id: true, name: true } } }, orderBy: { agent: { name: "asc" } } } }, orderBy: { name: "asc" } }) : [];

  const remarkOptions = [...new Set(remarkRows.map((row) => row.remarks?.trim()).filter((value): value is string => Boolean(value)))].slice(0, 300);
  const activePercentage = company.shareholders.filter((shareholder) => shareholder.status === "ACTIVE").reduce((sum, shareholder) => sum + Number(shareholder.percentage), 0);
  let shareholderOptions: string[] = [];
  if (tab === "shareholders" && canManageShareholders) {
    const session = await requireSession();
    const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
    const key = (name: string) => name.trim().replace(/\s+/g, " ").toUpperCase();
    const taken = new Set(company.shareholders.map((shareholder) => key(shareholder.name)));
    const rows = await db.shareholder.findMany({ where: { deletedAt: null, companyId: { not: companyId }, company: { deletedAt: null, ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }) } }, select: { name: true }, orderBy: { name: "asc" }, take: 500 });
    const partners = (await employeePartnersHidden()) ? [] : await db.owner.findMany({ where: superAdmin ? {} : { OR: [{ createdById: session.userId }, { companyLinks: { some: { company: { userAccess: { some: { userId: session.userId } } } } } }] }, select: { name: true }, orderBy: { name: "asc" }, take: 500 });
    shareholderOptions = [...new Set([...partners, ...rows].map((row) => key(row.name)))].filter((name) => !taken.has(name)).sort();
  }

  return (
    <>
      <div className="flex flex-col lg:h-[calc(100dvh-5rem)]">
      {/* Company header + tab bar: one shared block for every tab, pinned above the content (same size on Entries, Settings, Shareholders). */}
      <div className="sticky top-12 z-20 shrink-0 bg-[#f4f6f8] pb-3 lg:static">
        <PageHeader title={company.name} description={companyTypeLabel(company.companyType)} actions={<>{canReadExpenses ? <LinkButton href={`/expenses/${companyId}`} iconOnly icon={ReceiptIndianRupee} aria-label="Expenses" title="Expenses" className="!size-7 [&_svg]:!size-3.5" /> : null}{canViewReports ? <CompanyReportLinks company={company} /> : null}<StatusBadge tone={company.status === "ACTIVE" ? "success" : "neutral"}>{company.status}</StatusBadge></>} />
        <Tabs label="Company sections" active={tab} items={tabs.map(([key, label]) => ({ key, label, href: `/companies/${companyId}?tab=${key}` }))} />
      </div>
      <div className={tab === "entries" ? "grid min-h-0 flex-1 gap-3 lg:grid-cols-[220px_minmax(0,1fr)]" : "min-h-0 flex-1"}>
        {tab === "entries" ? <aside className="rounded-lg border bg-white p-2 lg:h-full lg:overflow-y-auto"><div className="mb-2 flex items-center justify-between gap-2 px-2"><span className="text-[11px] font-bold uppercase tracking-wide text-[#647386]">Agents</span>{canCreateAgents ? <FormModal compact size="md" trigger="Add agent" title="Add agent to this company"><AgentForm companies={[{ id: company.id, name: company.name }]} fixedCompany={{ id: company.id, name: company.name }} agentNames={agentNames.map((item) => item.name)} /></FormModal> : null}</div><nav className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:block lg:space-y-1 [&::-webkit-scrollbar]:hidden">{sidebarRows.map((row) => <Link prefetch={false} key={row.key} href={`/companies/${companyId}?tab=entries&agent=${row.agentId}${row.identifierId ? `&identifier=${row.identifierId}` : ""}`} className={`flex shrink-0 items-center justify-between gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-xs lg:py-2 ${(selectedRow ? selectedRow.key === row.key : selectedAgent === row.agentId) ? "bg-[#fff4d7] text-[#71500d]" : "hover:bg-[#f4f6f8]"}`}><span className="truncate font-semibold">{row.identifierName && row.unassigned ? <>{row.agentName} [<span className={UNASSIGNED_ID_CLASS} title="ID unassigned from this agent">{row.identifierName}</span>]</> : row.label}</span></Link>)}</nav></aside> : null}
        <main className="min-w-0 lg:h-full lg:overflow-y-auto">
          {tab === "entries" ? <><EntryScopeTabs pathname={`/companies/${companyId}`} params={{ tab: "entries", agent: selectedAgent, identifier: selectedIdentifier }} deleted={showDeleted} /><section className="overflow-hidden rounded-lg border bg-white"><div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"><h2 className="min-w-0 truncate whitespace-nowrap text-sm font-bold">{selectedAgentName ? <>{selectedAgentName}{selectedRow?.identifierName ? selectedRow.unassigned ? <> [{selectedRow.identifierName}]</> : <> ({selectedRow.identifierName})</> : null} <span className="hidden font-normal text-[#647386] sm:inline">entries</span></> : "Entries"}</h2><div className="flex shrink-0 items-center gap-1.5" data-table-filter-target="">{selectedAgent && selectedAgentName && canSendWhatsApp ? <AgentExportButton companyId={companyId} agentId={selectedAgent} agentName={selectedAgentName} format="png" href={`/api/companies/${companyId}/ledger/export?format=png&agent=${selectedAgent}`} /> : <LinkButton href={`/api/companies/${companyId}/ledger/export?format=png${selectedAgent ? `&agent=${selectedAgent}` : ""}`} size="sm" variant="secondary" iconOnly className="!size-7 !bg-[#9c27b0] !text-white !ring-0 hover:!brightness-110 [&_svg]:!size-3.5" icon={FileImage} aria-label="Export PNG image" title="Export PNG image" />}{selectedAgent && selectedAgentName && canSendWhatsApp ? <AgentExportButton companyId={companyId} agentId={selectedAgent} agentName={selectedAgentName} format="pdf" href={`/api/companies/${companyId}/ledger/export?format=pdf&agent=${selectedAgent}`} /> : <LinkButton href={`/api/companies/${companyId}/ledger/export?format=pdf${selectedAgent ? `&agent=${selectedAgent}` : ""}`} size="sm" variant="secondary" iconOnly className="!size-7 !bg-[#f44336] !text-white !ring-0 hover:!brightness-110 [&_svg]:!size-3.5" icon={FileText} aria-label="Export PDF" title="Export PDF" />}{selectedAgent && selectedAgentName && canSendWhatsApp ? <AgentExportButton companyId={companyId} agentId={selectedAgent} agentName={selectedAgentName} format="csv" href={`/api/companies/${companyId}/ledger/export?agent=${selectedAgent}`} /> : <LinkButton href={`/api/companies/${companyId}/ledger/export${selectedAgent ? `?agent=${selectedAgent}` : ""}`} size="sm" variant="secondary" iconOnly className="!size-7 !bg-[#4caf50] !text-white !ring-0 hover:!brightness-110 [&_svg]:!size-3.5" icon={FileSpreadsheet} aria-label="Export CSV (Excel)" title="Export CSV (Excel)" />}{selectedAgent && selectedAgentName && canSendWhatsApp ? <AgentWhatsAppButton key={selectedAgent} companyId={companyId} agentId={selectedAgent} agentName={selectedAgentName} /> : null}<span className="shrink-0 rounded-full border border-[#d5dbe6] bg-[#f7f8fa] px-3 py-1 text-xs text-[#647386]">Closing balance <b className={`ml-1 font-mono text-sm ${balanceTone(closingBalance)}`}>{closingBalance.toLocaleString(undefined, { maximumFractionDigits: 0, signDisplay: "negative" })}</b></span></div></div><div className="overflow-x-auto"><table className="w-full min-w-[800px] text-left text-xs"><thead className="bg-[#ffeebb] text-[#152235]"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Name</th><th className="px-3 py-2">Remarks</th><th className="px-3 py-2 text-right" title="Units moved (coins)">Coins</th><th className="px-3 py-2 text-right" title="Rate per coin">Rate</th><th className="px-3 py-2 text-right" title="Money = coins × rate">Credit</th><th className="px-3 py-2 text-right" title="Money = coins × rate">Debit</th><th className="px-3 py-2 text-right" title="Closing balance in money (coins × rate) after this entry">Balance</th></tr></thead><tbody>{pagedEntries.rows.map((line) => <EntryRow key={line.id} data={{ entryId: line.entryId, lineId: line.id, editable: line.entry.entryType === "TRANSACTION" && Boolean(selectedAgent), deleted: Boolean(line.entry.deletedAt), modified: modifiedEntryIds.has(line.entryId), counterparty: counterpartyOf(line), coins: line.coins.toString(), rate: line.rate.toString(), remarks: line.entry.remarks ?? "", entryDate: line.entry.entryDate.toISOString().slice(0, 10), companyId, ownerAgentId: line.agentId ?? selectedAgent, counterpartyAgentId: line.entry.lines.find((other) => other.id !== line.id && other.agentId)?.agentId ?? undefined }} className={line.entry.deletedAt ? "bg-[#ff5722] text-black" : modifiedEntryIds.has(line.entryId) ? "bg-[#1e3a8a] text-white" : Number(line.debit) > 0 ? "bg-[#f8d7da]" : "bg-[#fff3cd]"}><td className="whitespace-nowrap px-3 py-2">{dayStamp(line.entry.entryDate, line.entry.createdAt)}</td><td className="px-3 py-2">{counterpartyOf(line)}</td><td className="px-3 py-2">{line.entry.remarks || "-"}{line.entry.deletedAt ? " (Deleted)" : ""}</td><td className="px-3 py-2 text-right font-mono">{whole(line.coins)}</td><td className="px-3 py-2 text-right font-mono">{line.rate.toFixed(2)}</td><td className="px-3 py-2 text-right font-mono">{whole(line.credit)}</td><td className="px-3 py-2 text-right font-mono">{whole(line.debit)}</td><td className={`px-3 py-2 text-right font-mono font-semibold ${line.entry.deletedAt ? "" : balanceTone(line.closingBalance)}`}>{line.entry.deletedAt ? "-" : whole(line.closingBalance)}</td></EntryRow>)}</tbody></table></div>{!entries.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No ledger entries match this view.</p> : null}<Pagination pathname={`/companies/${companyId}`} params={{ tab: "entries", agent: selectedAgent, identifier: selectedIdentifier, deleted: showDeleted ? "1" : undefined }} page={pagedEntries.current} pages={pagedEntries.pages} total={pagedEntries.total} /></section></> : null}
          {canPostEntries ? <QuickEntryBar createCompanyIds={canCreateEntry ? entryCreateIds : []} editCompanyIds={canEditEntry ? entryEditIds : []} deleteCompanyIds={canDeleteEntry ? entryDeleteIds : []} key={selectedAgent ?? "all"} companies={(allEntryCompanies.length ? allEntryCompanies : [company]).map((item) => ({ id: item.id, name: item.name, defaultRate: item.id === company.id ? (company.defaultRate?.toString() ?? null) : null, agents: item.agents.map(({ agent, currentBalance }) => ({ id: agent.id, name: agent.name, balance: currentBalance?.toString?.() ?? "0" })) }))} remarkOptions={remarkOptions} initialIdempotencyKey={randomUUID()} fixedCompanyId={company.id} fixedAgentId={selectedAgent && company.agents.some(({ agent }) => agent.id === selectedAgent) ? selectedAgent : undefined} /> : null}
          {tab === "settings" ? <section className="rounded-lg border bg-white p-3"><h2 className="text-sm font-bold">Company Settings</h2><div className="mt-3"><EditCompanyForm canEdit={canEditCompany} company={{ id: company.id, name: company.name, code: company.code, notes: company.notes, companyType: company.companyType, createdAt: `${company.createdAt.getFullYear()}-${String(company.createdAt.getMonth() + 1).padStart(2, "0")}-${String(company.createdAt.getDate()).padStart(2, "0")}` }} /></div></section> : null}
          {tab === "shareholders" ? <div className="space-y-3">{canManageShareholders ? <div className="flex items-center justify-end gap-2"><AssignShareholderForm companyId={companyId} options={shareholderOptions} /></div> : null}<section className="overflow-hidden rounded-lg border bg-white"><div className="flex flex-wrap items-center justify-between gap-1 border-b px-3 py-2"><h2 className="text-sm font-bold">Shareholders</h2><span className="text-xs font-semibold">Company profit {money(pnl.profit)} · Expenses {money(pnl.expenses)} · Final PNL <span className={balanceTone(pnl.finalPnl)}>{money(pnl.finalPnl)}</span> · Active total {activePercentage.toFixed(2)}%</span></div><div className="overflow-x-auto"><table className="w-full min-w-[320px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Name</th><th className="px-3 py-2 text-right">Share</th>{canEditShareholders || canDeleteShareholders ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead><tbody>{company.shareholders.map((shareholder) => <tr key={shareholder.id} className="border-t"><td className="px-3 py-2 font-semibold">{shareholder.name}</td><td className="px-3 py-2 text-right font-mono">{shareholder.percentage.toFixed(2)}%</td>{canEditShareholders || canDeleteShareholders ? <td className="px-3 py-2"><div className="flex justify-end gap-1">{canEditShareholders ? <FormModal compact size="md" trigger="Edit" title={`Edit ${shareholder.name}`}><EditShareholderForm shareholder={{ id: shareholder.id, name: shareholder.name, percentage: shareholder.percentage.toString(), phone: shareholder.phone, email: shareholder.email }} /></FormModal> : null}{canDeleteShareholders ? <ActionButton action={unassignShareholderAction} fields={{ shareholderId: shareholder.id }} label="Unassign" danger confirmMessage={`Unassign ${shareholder.name} from this company?`} /> : null}</div></td> : null}</tr>)}</tbody></table></div></section></div> : null}
        </main>
      </div>
      </div>
    </>
  );
}
