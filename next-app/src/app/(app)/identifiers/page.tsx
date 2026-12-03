import type { Metadata } from "next";
import Link from "next/link";
import { SmartFilter } from "@/components/ui/smart-filter";
import { Pagination } from "@/components/ui/pagination";
import { EntryScopeTabs } from "@/components/ui/entry-scope-tabs";

import { FormModal } from "@/components/ui/form-modal";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { ActionButton } from "@/components/ui/action-button";
import { companyIdsWithCapability, fullAccessCompanyIds, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { deleteIdentifierAction, setIdentifierStatusAction } from "./actions";
import { EditIdentifierForm } from "./edit-identifier-form";
import { IdentifierForm } from "./identifier-form";
import { AddModal, SetupNotice } from "@/components/ui/setup-modal";
import { CompanyForm } from "../companies/company-form";
import { AgentForm } from "../agents/agent-form";
import { DeletedRecords } from "@/components/ui/deleted-records";
import { pageRows } from "@/lib/paging";
import { companyOptionsFor, siteOptionsFor } from "@/lib/services/site-options";
import { canAccessSites, canSeeSite, visibleSiteWhere } from "@/lib/auth/site-group-access";
import { whole, balanceTone, stamp } from "@/lib/format";
import { formatAgentSplits } from "@/lib/services/identifier-agent-assignment";

export const metadata: Metadata = { title: "IDs" };

export default async function IdentifiersPage({ searchParams }: { searchParams: Promise<{ q?: string; deleted?: string; page?: string; type?: string; status?: string; company?: string; site?: string }> }) {
  await requirePermission("identifiers.read");
  const { q = "", deleted, page, ...rest } = await searchParams;
  const isId = (value?: string) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);
  const typeFilter = rest.type === "AGENT" || rest.type === "SUB_AGENT" ? rest.type : undefined;
  const statusFilter = rest.status === "ACTIVE" || rest.status === "INACTIVE" ? rest.status : undefined;
  const companyFilter = isId(rest.company);
  const siteFilter = isId(rest.site);
  const showDeleted = deleted === "1";
  const term = q.trim();
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const accessFilter = superAdmin ? {} : { userAccess: { some: { userId: session.userId } } };
  // Buttons follow the per-company toggles (IDs: Create / Edit; Remove needs FULL access) so users never see a button the server refuses.
  const [createIds, editIds, fullIds] = await Promise.all([companyIdsWithCapability("identifiers_create"), companyIdsWithCapability("identifiers_edit"), fullAccessCompanyIds()]);
  const [canCreate, canUpdate, canDelete, companies, identifiers, allAgentNames] = await Promise.all([
    Promise.resolve(createIds === null || createIds.length > 0),
    Promise.resolve(editIds === null || editIds.length > 0),
    hasPermission("identifiers.delete"),
    db.company.findMany({ where: { deletedAt: null, status: "ACTIVE", ...accessFilter }, include: { agents: { where: { removedAt: null }, include: { agent: { select: { id: true, name: true, type: true } } }, orderBy: { agent: { name: "asc" } } } }, orderBy: { name: "asc" } }),
    db.agentIdentifier.findMany({ where: { deletedAt: null, ...(typeFilter ? { type: typeFilter } : {}), ...(statusFilter ? { status: statusFilter } : {}), ...(companyFilter ? { companyId: companyFilter } : {}), ...(siteFilter ? { siteId: siteFilter } : {}), AND: [...(superAdmin ? [] : [{ OR: [{ company: accessFilter }, { companyId: null }] }]), ...(term ? [{ OR: [{ value: { contains: term, mode: "insensitive" as const } }, { agent: { name: { contains: term, mode: "insensitive" as const } } }, { agentAssignments: { some: { effectiveTo: null, agent: { name: { contains: term, mode: "insensitive" as const } } } } }, { company: { name: { contains: term, mode: "insensitive" as const } } }] }] : [])] }, include: { company: { select: { name: true } }, site: { select: { name: true } }, agent: { select: { name: true } }, agentAssignments: { where: { effectiveTo: null }, include: { agent: { select: { id: true, name: true } } }, orderBy: [{ effectiveFrom: "asc" }, { position: "asc" }] }, _count: { select: { settlements: { where: { status: "POSTED" } } } } }, orderBy: [{ company: { name: "asc" } }, { value: "asc" }] }),
    db.agent.findMany({ where: { deletedAt: null }, select: { name: true }, orderBy: { name: "asc" }, take: 1000 }),
  ]);
  const options = companies.map((company) => ({ id: company.id, name: company.name, agents: company.agents.map(({ agent }) => agent) }));
  const createCompanies = companies.filter((company) => createIds === null || createIds.includes(company.id));
  const editCompanies = companies.filter((company) => editIds === null || editIds.includes(company.id));
  const mayEdit = (identifier: { companyId: string | null }) => canUpdate && (identifier.companyId === null || editIds === null || editIds.includes(identifier.companyId));
  const mayRemove = (identifier: { companyId: string | null }) => canDelete && (identifier.companyId === null || fullIds === null || fullIds.includes(identifier.companyId));
  const siteOptions = await siteOptionsFor(createCompanies);
  const sitesVisible = await canAccessSites();
  const siteFilterOptions = sitesVisible ? (await db.site.findMany({ where: await visibleSiteWhere(), select: { id: true, name: true }, orderBy: { name: "asc" } })).map((site) => ({ value: site.id, label: site.name })) : [];
  const filterValues = Object.fromEntries(Object.entries({ q, type: typeFilter, status: statusFilter, company: companyFilter, site: siteFilter }).filter(([, value]) => value)) as Record<string, string>;
  const deletedIds = showDeleted ? await db.agentIdentifier.findMany({ where: { deletedAt: { not: null }, ...(superAdmin ? {} : { OR: [{ company: accessFilter }, { companyId: null }] }), ...(term ? { value: { contains: term, mode: "insensitive" as const } } : {}) }, select: { id: true, value: true, deletedAt: true, deletedById: true, company: { select: { name: true } }, agent: { select: { name: true } }, agentAssignments: { where: { effectiveTo: null }, include: { agent: { select: { id: true, name: true } } }, orderBy: [{ effectiveFrom: "asc" }, { position: "asc" }] } }, orderBy: { deletedAt: "desc" } }) : [];
  const pagedIds = pageRows(identifiers, page);
  const pagedDeleted = pageRows(deletedIds, page);
  return (

    <>
      <PageHeader title="IDs" actions={canCreate ? <AddModal trigger="Add ID" title="Create ID" size="md" ready={siteOptions.length > 0} setup={<SetupNotice title="Create a site first" />}><IdentifierForm sites={siteOptions} companies={companyOptionsFor(createCompanies)} /></AddModal> : null} />
      <EntryScopeTabs pathname="/identifiers" params={{ ...filterValues }} deleted={showDeleted} />
      {showDeleted ? <section className="overflow-hidden rounded-lg border bg-white"><div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">Deleted IDs</h2><SmartFilter keep={{ deleted: "1" }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "ID, agent or company" }]} /></div><DeletedRecords title="Deleted IDs" rows={pagedDeleted.rows.map((id) => ({ id: id.id, name: id.value, detail: [id.company?.name, formatAgentSplits(id.agentAssignments.map((row) => ({ name: row.agent.name, splitPercentage: Number(row.splitPercentage) })))].filter((part) => part && part !== "-").join(" · "), deletedAt: id.deletedAt, deletedById: id.deletedById }))} /><Pagination pathname="/identifiers" params={{ q, deleted: "1" }} page={pagedDeleted.current} pages={pagedDeleted.pages} total={pagedDeleted.total} /></section> : (
      <section className="overflow-hidden rounded-lg border bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">ID directory</h2><SmartFilter values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "ID, agent or company" }, { name: "company", label: "Company", type: "select", options: companies.map((company) => ({ value: company.id, label: company.name })) }, { name: "site", label: "Site", type: "select", options: siteFilterOptions }, { name: "type", label: "Type", type: "select", options: [{ value: "AGENT", label: "Agent" }, { value: "SUB_AGENT", label: "Sub Agent" }] }, { name: "status", label: "Status", type: "select", options: [{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }] }]} /></div>
        <div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[900px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">ID</th><th className="px-3 py-2">Created</th><th className="px-3 py-2">Type</th>{sitesVisible ? <th className="px-3 py-2">Site</th> : null}<th className="px-3 py-2">Company</th><th className="px-3 py-2">Agent</th><th className="px-3 py-2 text-right">Rate</th><th className="px-3 py-2 text-right">Settlements</th><th className="px-3 py-2">Status</th>{canUpdate || canDelete ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead><tbody>{pagedIds.rows.map((identifier) => <tr key={identifier.id} className="border-t hover:bg-[#fafbfc]"><td className="px-3 py-2 font-mono font-semibold"><Link prefetch={false} href={`/identifiers/${identifier.id}`} className="text-[#8a6012] hover:underline">{identifier.value}</Link></td><td className="whitespace-nowrap px-3 py-2 text-[#647386]">{stamp(identifier.createdAt)}</td><td className="px-3 py-2">{identifier.type === "SUB_AGENT" ? "Sub-agent" : "Agent"}</td>{sitesVisible ? <td className="px-3 py-2">{identifier.site?.name ?? "-"}</td> : null}<td className="px-3 py-2">{identifier.company?.name ?? "-"}</td><td className="px-3 py-2">{formatAgentSplits(identifier.agentAssignments.map((row) => ({ name: row.agent.name, splitPercentage: Number(row.splitPercentage), commissionMode: row.commissionMode })))}</td><td className="px-3 py-2 text-right font-mono">{identifier.percentageRate.toFixed(2)}%</td><td className="px-3 py-2 text-right font-mono">{identifier._count.settlements}</td><td className="px-3 py-2"><StatusBadge tone={identifier.status === "ACTIVE" ? "success" : "neutral"}>{identifier.status}</StatusBadge></td>{canUpdate || canDelete ? <td className="px-3 py-2"><div className="flex justify-end gap-1">{mayEdit(identifier) ? <FormModal compact size="md" trigger="Edit" title={`Edit ${identifier.value}`}><EditIdentifierForm identifier={{ id: identifier.id, value: identifier.value, type: identifier.type, percentageRate: identifier.percentageRate.toString(), companyId: identifier.companyId, agents: identifier.agentAssignments.map((row) => ({ id: row.agentId, splitPercentage: Number(row.splitPercentage), commissionMode: row.commissionMode, commissionPercentage: row.commissionPercentage == null ? null : Number(row.commissionPercentage) })) }} companies={companyOptionsFor(editCompanies)} /></FormModal> : null}{mayEdit(identifier) ? <ActionButton action={setIdentifierStatusAction} fields={{ identifierId: identifier.id, status: identifier.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }} label={identifier.status === "ACTIVE" ? "Deactivate" : "Activate"} /> : null}{mayRemove(identifier) ? <ActionButton action={deleteIdentifierAction} fields={{ identifierId: identifier.id }} label="Remove" danger confirmMessage={`Remove ID ${identifier.value}?`} /> : null}</div></td> : null}</tr>)}</tbody></table></div>
        {!identifiers.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">{term ? "No IDs match this search." : "No IDs yet."}</p> : null}
        <Pagination pathname="/identifiers" params={{ ...filterValues }} page={pagedIds.current} pages={pagedIds.pages} total={pagedIds.total} />
      </section>
      )}
    </>
  );
}
