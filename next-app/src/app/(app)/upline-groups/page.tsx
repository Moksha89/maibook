import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { ViewToggle } from "@/components/ui/view-toggle";
import { SmartFilter } from "@/components/ui/smart-filter";
import { accessibleCompanyIds, fullAccessCompanyIds, createRightIsScoped, hasPermission, requireAnyPermission } from "@/lib/auth/permissions";
import { assignedGroupIds, canAccessGroups, visibleGroupWhere, visibleSiteWhere } from "@/lib/auth/site-group-access";
import { db } from "@/lib/db";
import { pageRows } from "@/lib/paging";
import { directoryView } from "@/lib/view-preference";
import { UplineGroupFormBody } from "../companies/[companyId]/workspace-forms";
import { deleteUplineGroupAction } from "../companies/[companyId]/actions";
import { ActionButton } from "@/components/ui/action-button";
import { FormModal } from "@/components/ui/form-modal";

export default async function UplineGroupsPage({ searchParams }: { searchParams: Promise<{ view?: string; page?: string; q?: string }> }) {
  // The list opens for "can view" OR "Can create upline groups" (the create-only toggle); without view access members, rates and links stay hidden.
  await requireAnyPermission("uplines.read", "upline_groups.read");
  const query = await searchParams;
  const view = await directoryView("upline-groups", query.view);
  const companyIds = await accessibleCompanyIds();
  const [canRead, canCreateRaw, createScoped, canEditRole, canDelete] = await Promise.all([
    canAccessGroups(), hasPermission("upline_groups.create"), createRightIsScoped("upline_groups.create"), (await hasPermission("upline_groups.update")) || (await hasPermission("uplines.update")), hasPermission("uplines.delete"),
  ]);
  const canCreate = Boolean(canCreateRaw && canRead);
  const groups = await db.uplineGroup.findMany({ where: await visibleGroupWhere(), include: { members: { where: companyIds === null ? {} : { upline: { companyId: { in: companyIds } } }, include: { upline: { select: { name: true } } } }, sites: { where: await visibleSiteWhere(), select: { name: true }, orderBy: { name: "asc" } } }, orderBy: { name: "asc" } });
  const writableGroupIds = new Set((await assignedGroupIds("FULL")) ?? groups.map((group) => group.id));
  const mayEdit = (groupId: string) => canEditRole && writableGroupIds.has(groupId);
  const groupTerm = (query.q ?? "").trim().toLowerCase();
  const filteredGroups = groups.filter((group) => !groupTerm || [group.name, ...group.members.map((member) => member.upline.name), ...group.sites.map((site) => site.name)].join(" ").toLowerCase().includes(groupTerm));
  const filterValues: Record<string, string> = groupTerm ? { q: (query.q ?? "").trim() } : {};
  const paged = pageRows(filteredGroups, query.page);
  const fullIds = await fullAccessCompanyIds();
  // A toggle-only creator picks the company the new group belongs to: only companies they have FULL access on.
  const createCompanies = createScoped ? await db.company.findMany({ where: { deletedAt: null, id: { in: fullIds ?? [] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : undefined;
  const Ref = ({ href, className, children }: { href: string; className: string; children: React.ReactNode }) => canRead ? <Link href={href} className={className}>{children}</Link> : <span className="font-semibold">{children}</span>;
  const memberText = (group: (typeof groups)[number]) => canRead ? group.members.map((member) => `${member.upline.name} ${member.percentageRate.toFixed(2)}%`).join(", ") || "-" : "-";
  const siteText = (group: (typeof groups)[number]) => group.sites.map((site) => site.name).join(", ") || "-";
  const mayChange = (group: (typeof groups)[number]) => fullIds === null || !group.companyId || fullIds.includes(group.companyId);
  const actions = (group: (typeof groups)[number]) => (canEditRole || canDelete) && mayChange(group) ? <div className="flex justify-end gap-1">{mayEdit(group.id) ? <FormModal compact size="sm" trigger="Edit" title={`Edit ${group.name}`}><UplineGroupFormBody group={{ id: group.id, name: group.name }} /></FormModal> : null}{canDelete ? <ActionButton action={deleteUplineGroupAction} fields={{ groupId: group.id }} label="Delete" danger confirmMessage={`Delete the group ${group.name}?`} /> : null}</div> : null;
  return <>
    <PageHeader title="Upline groups" actions={<><SmartFilter keep={{ view }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Group, member or site" }]} /><ViewToggle section="upline-groups" view={view} />{canCreate ? <FormModal compact size="sm" trigger="Add group" title="Create upline group"><UplineGroupFormBody companies={createCompanies} /></FormModal> : null}</>} />
    {!groups.length ? <p className="rounded-lg border bg-white px-3 py-8 text-center text-xs text-[#647386]">No upline groups yet.</p> : view === "grid" ? (
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{paged.rows.map((group) => <div key={group.id} className="flex flex-col rounded-lg border bg-white p-3 text-xs"><Ref href={`/upline-groups/${group.id}`} className="truncate text-sm font-bold text-[#0d1a2c] hover:text-[#2196f3]">{group.name}</Ref><p className="mt-1.5 text-[#3b4d63]">{memberText(group)}</p><p className="mt-1 text-[#647386]">{siteText(group)}</p><div className="mt-2 flex justify-end border-t pt-2">{actions(group)}</div></div>)}</div>
    ) : (
      <section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[560px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Group</th><th className="px-3 py-2">Members and rates</th><th className="px-3 py-2">Sites</th>{canEditRole || canDelete ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead><tbody>{paged.rows.map((group) => <tr key={group.id} className="border-t"><td className="px-3 py-2 font-semibold"><Ref href={`/upline-groups/${group.id}`} className="text-[#815e15] hover:underline">{group.name}</Ref></td><td className="px-3 py-2">{memberText(group)}</td><td className="px-3 py-2">{siteText(group)}</td>{canEditRole || canDelete ? <td className="px-3 py-2">{actions(group)}</td> : null}</tr>)}</tbody></table></div></section>
    )}
    {groups.length ? <div className="mt-2 overflow-hidden rounded-lg border bg-white"><Pagination pathname="/upline-groups" params={{ view, ...filterValues }} page={paged.current} pages={paged.pages} total={paged.total} /></div> : null}
  </>;
}
