import type { Metadata } from "next";
import { SmartFilter } from "@/components/ui/smart-filter";
import { Pagination } from "@/components/ui/pagination";
import { EntryScopeTabs } from "@/components/ui/entry-scope-tabs";
import Link from "next/link";

import { FormModal } from "@/components/ui/form-modal";
import { PageHeader } from "@/components/ui/page-header";
import { StatusBadge } from "@/components/ui/status-badge";
import { ActionButton } from "@/components/ui/action-button";
import { hasPermission, requirePermission, companyIdsWithCapability, fullAccessCompanyIds } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { deleteCompanyAction, setCompanyStatusAction } from "./actions";
import { CompanyForm } from "./company-form";
import { EditCompanyForm } from "./edit-company-form";
import { DeletedRecords } from "@/components/ui/deleted-records";
import { pageRows } from "@/lib/paging";
import { LinkButton } from "@/components/ui/button";
import { balanceTone } from "@/lib/format";
import { ViewToggle } from "@/components/ui/view-toggle";
import { directoryView } from "@/lib/view-preference";
import { CompanyReportLinks } from "./report-links";
import { companyTypeLabel } from "@/lib/company-type";

export const metadata: Metadata = { title: "Companies" };

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<{ q?: string; deleted?: string; page?: string; view?: string; type?: string; status?: string }> }) {
  await requirePermission("companies.read");
  const session = await requireSession();
  const { q = "", deleted, page, view: requestedView, type: typeParam, status: statusParam } = await searchParams;
  const typeFilter = typeParam === "SELF" || typeParam === "WHATSAPP" ? typeParam : undefined;
  const statusFilter = statusParam === "ACTIVE" || statusParam === "INACTIVE" || statusParam === "ARCHIVED" ? statusParam : undefined;
  const view = await directoryView("companies", requestedView);
  const showDeleted = deleted === "1";
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  // Edit / Deactivate follow the per-company "Edit company" toggle; Remove needs FULL access (what the server checks).
  const [editIds, fullIds] = await Promise.all([companyIdsWithCapability("company_edit"), fullAccessCompanyIds()]);
  const [canCreate, canUpdate, canDelete, companies] = await Promise.all([hasPermission("companies.create"), hasPermission("companies.update"), hasPermission("companies.delete"), db.company.findMany({
    where: {
      deletedAt: null,
      ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }),
      ...(q.trim() ? { OR: [{ name: { contains: q.trim(), mode: "insensitive" } }, { code: { contains: q.trim(), mode: "insensitive" } }] } : {}),
      ...(typeFilter ? { companyType: typeFilter } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
    },
    include: { _count: { select: { agents: true, ledgerEntries: true, identifiers: true } } },
    orderBy: { name: "asc" },
  })]);
  const balanceRows = await db.companyAgent.groupBy({ by: ["companyId"], where: { companyId: { in: companies.map((company) => company.id) }, removedAt: null }, _sum: { currentBalance: true } });
  const balances = new Map(balanceRows.map((row) => [row.companyId, Number(row._sum.currentBalance ?? 0)]));
  const companyIds = companies.map((company) => company.id);
  const groupRows = await db.uplineGroup.findMany({ where: { OR: [{ companyId: { in: companyIds } }, { members: { some: { upline: { companyId: { in: companyIds } } } } }] }, select: { name: true, companyId: true, members: { select: { upline: { select: { companyId: true } } } } }, orderBy: { name: "asc" } });
  const groupsOf = (companyId: string) => groupRows.filter((group) => group.companyId === companyId || group.members.some((member) => member.upline.companyId === companyId)).map((group) => group.name).join(", ") || "-";
  const filterValues = Object.fromEntries(Object.entries({ q, type: typeFilter, status: statusFilter }).filter(([, value]) => value)) as Record<string, string>;
  const money = (value: number) => value.toLocaleString("en-IN", { maximumFractionDigits: 0, signDisplay: "negative" });
  type Row = (typeof companies)[number];
  const mayEdit = (company: Row) => canUpdate && (editIds === null || editIds.includes(company.id));
  const mayRemove = (company: Row) => canDelete && (fullIds === null || fullIds.includes(company.id));
  const actions = (company: Row) => <div className="flex flex-wrap justify-end gap-1"><LinkButton href={`/companies/${company.id}`} size="xs" iconOnly variant="secondary">Open</LinkButton>{mayEdit(company) ? <FormModal compact trigger="Edit" title={`Edit ${company.name}`}><EditCompanyForm company={{ id: company.id, name: company.name, code: company.code, notes: company.notes, companyType: company.companyType, createdAt: `${company.createdAt.getFullYear()}-${String(company.createdAt.getMonth() + 1).padStart(2, "0")}-${String(company.createdAt.getDate()).padStart(2, "0")}` }} /></FormModal> : null}<CompanyReportLinks company={company} />{mayEdit(company) ? <ActionButton action={setCompanyStatusAction} fields={{ companyId: company.id, status: company.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }} label={company.status === "ACTIVE" ? "Deactivate" : "Activate"} /> : null}{mayRemove(company) ? <ActionButton action={deleteCompanyAction} fields={{ companyId: company.id }} label="Remove" danger confirmMessage={`Remove ${company.name}? This cannot be undone.`} /> : null}</div>;
  const pagedCompanies = pageRows(companies, page);
  const deletedCompanies = showDeleted ? await db.company.findMany({ where: { deletedAt: { not: null }, ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }), ...(q.trim() ? { name: { contains: q.trim(), mode: "insensitive" as const } } : {}) }, select: { id: true, name: true, notes: true, deletedAt: true, deletedById: true }, orderBy: { deletedAt: "desc" } }) : [];
  const pagedDeleted = pageRows(deletedCompanies, page);

  return (
    <>
      <PageHeader title="Companies" actions={<><ViewToggle section="companies" view={view} />{canCreate ? <FormModal trigger="Add company" title="Create company"><CompanyForm /></FormModal> : null}</>} />
      <EntryScopeTabs pathname="/companies" params={{ q, view, type: typeFilter, status: statusFilter }} deleted={showDeleted} allLabel="All companies" />
      {showDeleted ? <section className="overflow-hidden rounded-lg border bg-white"><div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">Deleted companies</h2><SmartFilter keep={{ deleted: "1" }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Name or code" }]} /></div><DeletedRecords title="Deleted companies" rows={pagedDeleted.rows.map((company) => ({ id: company.id, name: company.name, detail: company.notes, deletedAt: company.deletedAt, deletedById: company.deletedById }))} /><Pagination pathname="/companies" params={{ q, view, deleted: "1" }} page={pagedDeleted.current} pages={pagedDeleted.pages} total={pagedDeleted.total} /></section> : (
      view === "grid" ? (
      <section>
        <div className="mb-2 flex justify-end"><SmartFilter keep={{ view: "grid" }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Name or code" }, { name: "type", label: "Type", type: "select", options: [{ value: "WHATSAPP", label: "WhatsApp" }, { value: "SELF", label: "Self" }] }, { name: "status", label: "Status", type: "select", options: [{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }, { value: "ARCHIVED", label: "Archived" }] }]} /></div>
        {!companies.length ? <p className="rounded-lg border bg-white px-3 py-8 text-center text-xs text-[#647386]">No companies match this view.</p> : <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{pagedCompanies.rows.map((company) => { const balance = balances.get(company.id) ?? 0; return <div key={company.id} className="flex flex-col rounded-lg border bg-white p-3 text-xs"><div className="flex items-start justify-between gap-2"><Link prefetch={false} href={`/companies/${company.id}`} className="truncate text-sm font-bold text-[#0d1a2c] hover:text-[#2196f3]">{company.name}</Link><StatusBadge tone={company.status === "ACTIVE" ? "success" : "neutral"}>{company.status}</StatusBadge></div><p className="mt-1 truncate text-[#647386]"><span className="font-semibold text-[#3b4d63]">{companyTypeLabel(company.companyType)}</span> · {groupsOf(company.id)}</p><div className="mt-1.5 flex items-center justify-between font-mono"><span className="text-[#647386]">{company._count.identifiers} IDs · {company._count.agents} agents</span><span className={balanceTone(balance)}>{money(balance)}</span></div><div className="mt-2 border-t pt-2">{actions(company)}</div></div>; })}</div>}
        <div className="mt-2 overflow-hidden rounded-lg border bg-white"><Pagination pathname="/companies" params={{ q, view, type: typeFilter, status: statusFilter }} page={pagedCompanies.current} pages={pagedCompanies.pages} total={pagedCompanies.total} /></div>
      </section>
      ) : (
      <section className="overflow-hidden rounded-lg border bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-bold">Company directory</h2>
          <SmartFilter keep={{ view: "list" }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Name or code" }, { name: "type", label: "Type", type: "select", options: [{ value: "WHATSAPP", label: "WhatsApp" }, { value: "SELF", label: "Self" }] }, { name: "status", label: "Status", type: "select", options: [{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }, { value: "ARCHIVED", label: "Archived" }] }]} />
        </div>
        <div className="overflow-x-auto">
          <table data-nofilter className="w-full min-w-[900px] text-left text-xs">
            <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2">Type</th><th className="px-3 py-2 text-right">IDs</th><th className="px-3 py-2 text-right">Agents</th><th className="px-3 py-2">Upline groups</th><th className="px-3 py-2 text-right">Closing balance</th><th className="px-3 py-2">Status</th><th className="px-3 py-2 text-right">Actions</th></tr></thead>
            <tbody>{pagedCompanies.rows.map((company) => { const balance = balances.get(company.id) ?? 0; return <tr key={company.id} className="border-t hover:bg-[#fafbfc]"><td className="px-3 py-2 font-semibold"><Link prefetch={false} href={`/companies/${company.id}`} className="text-[#8a6012] hover:underline">{company.name}</Link></td><td className="px-3 py-2">{companyTypeLabel(company.companyType)}</td><td className="px-3 py-2 text-right font-mono">{company._count.identifiers}</td><td className="px-3 py-2 text-right font-mono">{company._count.agents}</td><td className="px-3 py-2">{groupsOf(company.id)}</td><td className={`px-3 py-2 text-right font-mono ${balanceTone(balance)}`}>{money(balance)}</td><td className="px-3 py-2"><StatusBadge tone={company.status === "ACTIVE" ? "success" : "neutral"}>{company.status}</StatusBadge></td><td className="px-3 py-2">{actions(company)}</td></tr>; })}</tbody>
          </table>
        </div>
        {!companies.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No companies match this view.</p> : null}
        <Pagination pathname="/companies" params={{ q, view, type: typeFilter, status: statusFilter }} page={pagedCompanies.current} pages={pagedCompanies.pages} total={pagedCompanies.total} />
      </section>
      )
      )}
    </>
  );
}
