import Link from "next/link";

import { ActionButton } from "@/components/ui/action-button";
import { FormModal } from "@/components/ui/form-modal";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { ViewToggle } from "@/components/ui/view-toggle";
import { SmartFilter } from "@/components/ui/smart-filter";
import { accessibleCompanyIds, fullAccessCompanyIds, createRightIsScoped, hasPermission, requireAnyPermission, siteAccessWhere, siteLinkedWhere, groupAccessWhere } from "@/lib/auth/permissions";
import { assignedSiteIds, assignmentsApply, canAccessSites, parentGroupsForSiteCreate, visibleGroupWhere, visibleSiteWhere } from "@/lib/auth/site-group-access";
import { db } from "@/lib/db";
import { stamp } from "@/lib/format";
import { pageRows } from "@/lib/paging";
import { directoryView } from "@/lib/view-preference";
import { deleteSiteAction } from "./actions";
import { AssignSiteGroupBody, SiteFormBody } from "./site-forms";

export default async function SitesPage({ searchParams }: { searchParams: Promise<{ page?: string; view?: string; q?: string; group?: string }> }) {
  // The list opens for "can view" OR "Can create sites" (the create-only toggle); without view access names are plain text and upline % stay hidden.
  await requireAnyPermission("uplines.read", "sites.read");
  const { page, view: requestedView, q = "", group: groupParam } = await searchParams;
  const view = await directoryView("sites", requestedView);
  const companyIds = await accessibleCompanyIds();
  const [canRead, canCreateRaw, createScoped, canEditRole, canDelete] = await Promise.all([
    canAccessSites(), hasPermission("sites.create"), createRightIsScoped("sites.create"), (await hasPermission("sites.update")) || (await hasPermission("uplines.update")), hasPermission("uplines.delete"),
  ]);
  const canCreate = Boolean(canCreateRaw && canRead);
  const [sites, groups] = await Promise.all([
    db.site.findMany({ where: await visibleSiteWhere(), include: { uplineGroup: { select: { id: true, name: true, companyId: true } }, _count: { select: { identifiers: { where: { deletedAt: null } } } } }, orderBy: { name: "asc" } }),
    db.uplineGroup.findMany({ where: await visibleGroupWhere(), select: { id: true, name: true, companyId: true }, orderBy: { name: "asc" } }),
  ]);
  // Upline percentages show only for sites linked to the user's companies; changes need what the server asks (FULL on a company-tied group's company, or no IDs in companies the user can't access).
  const [linkedRows, fullIds, outsideRows] = companyIds === null ? [null, null, []] : await Promise.all([
    db.site.findMany({ where: siteLinkedWhere(companyIds), select: { id: true } }),
    fullAccessCompanyIds(),
    db.agentIdentifier.findMany({ where: { siteId: { in: sites.map((site) => site.id) }, companyId: { notIn: companyIds, not: null } }, distinct: ["siteId"], select: { siteId: true } }),
  ]);
  const linkedIds = linkedRows ? new Set(linkedRows.map((row) => row.id)) : null;
  const outsideSites = new Set(outsideRows.map((row) => row.siteId));
  const seesPercentage = (siteId: string) => canRead && (linkedIds === null || linkedIds.has(siteId));
  const mayChange = (site: (typeof sites)[number]) => companyIds === null || (site.uplineGroup?.companyId ? Boolean(fullIds?.includes(site.uplineGroup.companyId)) : !outsideSites.has(site.id));
  const groupOptions = groups.map((group) => ({ id: group.id, label: group.name }));
  // A toggle-only creator may only drop the new site into a group tied to a company they have FULL access on.
  const writableIds = new Set((await assignedSiteIds("FULL")) ?? sites.map((site) => site.id));
  const mayEdit = (siteId: string) => canEditRole && writableIds.has(siteId);
  const createParents = createScoped || (await assignmentsApply()) ? await parentGroupsForSiteCreate() : groups;
  const createGroupOptions = createParents.map((group) => ({ id: group.id, label: group.name }));
  const Ref = ({ href, className, children }: { href: string; className: string; children: React.ReactNode }) => canRead ? <Link prefetch={false} href={href} className={className}>{children}</Link> : <span className="font-semibold">{children}</span>;
  const showActions = canEditRole || canDelete;
  const term = q.trim().toLowerCase();
  const filteredSites = sites.filter((site) => (!term || site.name.toLowerCase().includes(term) || (site.uplineGroup?.name ?? "").toLowerCase().includes(term)) && (!groupParam || (groupParam === "none" ? !site.uplineGroup : site.uplineGroup?.id === groupParam)));
  const filterValues = Object.fromEntries(Object.entries({ q: q.trim(), group: groupParam }).filter(([, value]) => value)) as Record<string, string>;
  const paged = pageRows(filteredSites, page);
  const actions = (site: (typeof sites)[number]) => showActions ? <div className="flex justify-end gap-1">
    {mayEdit(site.id) && mayChange(site) ? <FormModal compact size="sm" trigger="Assign" title={`Assign ${site.name}`}><AssignSiteGroupBody siteId={site.id} currentGroupId={site.uplineGroupId} groups={groupOptions} /></FormModal> : null}
    {mayEdit(site.id) && mayChange(site) ? <FormModal compact size="sm" trigger="Edit" title={`Edit ${site.name}`}><SiteFormBody site={{ id: site.id, name: site.name, uplinePercentage: seesPercentage(site.id) ? site.uplinePercentage.toString() : "", uplineGroupId: site.uplineGroupId }} groups={groupOptions} /></FormModal> : null}
    {canDelete && mayChange(site) ? <ActionButton action={deleteSiteAction} fields={{ siteId: site.id }} label="Delete" danger confirmMessage={`Delete the site ${site.name}?`} /> : null}
  </div> : null;
  const group = (site: (typeof sites)[number]) => site.uplineGroup ? <Ref href={`/upline-groups/${site.uplineGroup.id}`} className="font-semibold text-[#815e15] hover:underline">{site.uplineGroup.name}</Ref> : "-";
  return <>
    <PageHeader title="Sites" actions={<><SmartFilter keep={{ view }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Site or group" }, { name: "group", label: "Upline group", type: "select", options: [{ value: "none", label: "No group" }, ...groups.map((group) => ({ value: group.id, label: group.name }))] }]} /><ViewToggle section="sites" view={view} />{canCreate ? <FormModal size="sm" trigger="Add site" title="Create site"><SiteFormBody groups={createGroupOptions} groupRequired={createScoped} /></FormModal> : null}</>} />
    {!sites.length ? <p className="rounded-lg border bg-white px-3 py-8 text-center text-xs text-[#647386]">No sites yet.</p> : view === "grid" ? (
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{paged.rows.map((site) => <div key={site.id} className="flex flex-col rounded-lg border bg-white p-3 text-xs">
        <div className="flex items-start justify-between gap-2"><Ref href={`/sites/${site.id}`} className="truncate text-sm font-bold text-[#0d1a2c] hover:text-[#2196f3]">{site.name}</Ref><span className="shrink-0 font-mono font-semibold">{seesPercentage(site.id) ? `${site.uplinePercentage.toFixed(2)}%` : "-"}</span></div>
        <p className="mt-1 truncate text-[#647386]">{group(site)}</p>
        <div className="mt-1.5 flex items-center justify-between font-mono text-[#647386]"><span>{site._count.identifiers} IDs</span><span>{stamp(site.createdAt)}</span></div>
        {showActions ? <div className="mt-2 border-t pt-2">{actions(site)}</div> : null}
      </div>)}</div>
    ) : (
      <section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[640px] text-left text-xs">
        <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Site</th><th className="px-3 py-2 text-right">Upline %</th><th className="whitespace-nowrap px-3 py-2">Upline group</th><th className="px-3 py-2 text-right">IDs</th><th className="px-3 py-2">Created</th>{showActions ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead>
        <tbody>{paged.rows.map((site) => <tr key={site.id} className="border-t hover:bg-[#fafbfc]">
          <td className="px-3 py-2 font-semibold"><Ref href={`/sites/${site.id}`} className="text-[#8a6012] hover:underline">{site.name}</Ref></td>
          <td className="px-3 py-2 text-right font-mono">{seesPercentage(site.id) ? `${site.uplinePercentage.toFixed(2)}%` : "-"}</td>
          <td className="whitespace-nowrap px-3 py-2">{group(site)}</td>
          <td className="px-3 py-2 text-right font-mono">{site._count.identifiers}</td>
          <td className="whitespace-nowrap px-3 py-2 text-[#647386]">{stamp(site.createdAt)}</td>
          {showActions ? <td className="px-3 py-2">{actions(site)}</td> : null}
        </tr>)}</tbody>
      </table></div></section>
    )}
    {sites.length ? <div className="mt-2 overflow-hidden rounded-lg border bg-white"><Pagination pathname="/sites" params={{ view, ...filterValues }} page={paged.current} pages={paged.pages} total={paged.total} /></div> : null}
  </>;
}
