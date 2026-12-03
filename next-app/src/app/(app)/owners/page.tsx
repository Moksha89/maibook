import Link from "next/link";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { ViewToggle } from "@/components/ui/view-toggle";
import { SmartFilter } from "@/components/ui/smart-filter";
import { ActionButton } from "@/components/ui/action-button";
import { StatusBadge } from "@/components/ui/status-badge";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { partnerAccessMode, partnerCapabilities, visiblePartnerWhere } from "@/lib/auth/partner-access";
import { grantsOfRow } from "@/lib/auth/partner-grants";
import { db } from "@/lib/db";
import { pageRows } from "@/lib/paging";
import { directoryView } from "@/lib/view-preference";
import { partnerBalanceDue } from "@/lib/services/partner-entries";
import { partnerSharesForEvents } from "@/lib/services/partner-pnl";
import { EditOwnerForm, OwnerForm } from "./owner-form";
import { deleteOwnerAction } from "./actions";
import { TransferForm } from "./transfer-form";
import { balanceTone, whole } from "@/lib/format";

const money = (value: number) => Number(whole(value)).toLocaleString("en-IN");

export default async function OwnersPage({ searchParams }: { searchParams: Promise<{ view?: string; page?: string; q?: string; status?: string }> }) {
  await requirePermission("owners.read");
  const query = await searchParams;
  const view = await directoryView("owners", query.view);
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const access = superAdmin ? {} : { userAccess: { some: { userId: session.userId } } };
  const [canCreate, canEdit, canDelete, companies, owners] = await Promise.all([
    hasPermission("owners.create"), hasPermission("owners.update"), hasPermission("owners.delete"),
    db.company.findMany({ where: { deletedAt: null, ...access }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    db.owner.findMany({ where: await visiblePartnerWhere(), include: { phoneNumbers: true, companyLinks: { select: { companyId: true } } }, orderBy: { name: "asc" } }),
  ]);
  const ownerIds = owners.map((owner) => owner.id);
  // Admin: the row pencil / entry add follow the union of company-derived rights and the direct per-partner grant (the server re-checks every action anyway).
  const mode = await partnerAccessMode();
  const capsOf = new Map(mode === "union" ? await Promise.all(owners.map(async (owner) => [owner.id, await partnerCapabilities(owner.id)] as const)) : []);
  const rowCan = (ownerId: string, key: "profile_edit" | "entries_create") => mode !== "union" || Boolean(capsOf.get(ownerId)?.[key]);
  const accessibleIds = new Set(companies.map((company) => company.id));
  const histories = ownerIds.length ? await db.ownerShareHistory.findMany({ where: { ownerId: { in: ownerIds }, companyId: { in: [...accessibleIds] } }, orderBy: { effectiveFrom: "asc" } }) : [];
  const companyIds = [...new Set([...owners.flatMap((owner) => owner.companyLinks.map((link) => link.companyId)), ...histories.map((row) => row.companyId)].filter((id) => accessibleIds.has(id)))];
  const [settlements, expenses, payments] = companyIds.length || ownerIds.length ? await Promise.all([
    companyIds.length ? db.settlement.findMany({ where: { companyId: { in: companyIds }, status: "POSTED" }, select: { companyId: true, createdAt: true, amount: true, absoluteAmount: true, agentShare: true, uplineShare: true, companyShare: true } }) : Promise.resolve([]),
    companyIds.length ? db.expense.findMany({ where: { companyId: { in: companyIds }, deletedAt: null }, select: { companyId: true, createdAt: true, amount: true } }) : Promise.resolve([]),
    ownerIds.length ? db.ownerEntry.findMany({ where: { ownerId: { in: ownerIds }, deletedAt: null }, select: { ownerId: true, direction: true, amount: true } }) : Promise.resolve([]),
  ]) : [[], [], []];
  const balances = new Map<string, number>();
  for (const owner of owners) {
    const ownerCompanyIds = new Set([...owner.companyLinks.map((link) => link.companyId), ...histories.filter((row) => row.ownerId === owner.id).map((row) => row.companyId)].filter((id) => accessibleIds.has(id)));
    let profit = 0;
    for (const companyId of ownerCompanyIds) {
      const history = histories.filter((row) => row.ownerId === owner.id && row.companyId === companyId);
      profit += partnerSharesForEvents(history, settlements.filter((row) => row.companyId === companyId), expenses.filter((row) => row.companyId === companyId)).pnlShare;
    }
    balances.set(owner.id, partnerBalanceDue(profit, payments.filter((row) => row.ownerId === owner.id).map((row) => ({ direction: row.direction, amount: Number(row.amount.toString()) }))));
  }
  const ownerTerm = (query.q ?? "").trim().toLowerCase();
  const ownerStatus = query.status === "ACTIVE" || query.status === "INACTIVE" ? query.status : undefined;
  const filteredOwners = owners.filter((owner) => (!ownerTerm || [owner.name, owner.email ?? "", ...((owner as { phoneNumbers?: { phone?: string; number?: string }[] }).phoneNumbers ?? []).map((phone) => phone.phone ?? phone.number ?? "")].join(" ").toLowerCase().includes(ownerTerm)) && (!ownerStatus || owner.status === ownerStatus));
  const filterValues = Object.fromEntries(Object.entries({ q: (query.q ?? "").trim(), status: ownerStatus }).filter(([, value]) => value)) as Record<string, string>;
  const paged = pageRows(filteredOwners, query.page);
  const partnerOptions = owners.filter((owner) => rowCan(owner.id, "entries_create")).map((owner) => ({ id: owner.id, name: owner.name }));
  const rowActions = (owner: (typeof owners)[number]) => canEdit || canDelete ? <div className="flex justify-end gap-1">{canEdit && rowCan(owner.id, "profile_edit") ? <EditOwnerForm owner={{ id: owner.id, name: owner.name, email: owner.email ?? "", phone: owner.phoneNumbers[0]?.phone ?? "" }} /> : null}{canDelete && rowCan(owner.id, "profile_edit") ? <ActionButton action={deleteOwnerAction} fields={{ ownerId: owner.id }} label="Delete" danger confirmMessage={`Remove ${owner.name}?`} /> : null}</div> : null;
  return <>
    <PageHeader title="Owners and business partners" actions={<><SmartFilter keep={{ view }} values={filterValues} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Name, phone or email" }, { name: "status", label: "Status", type: "select", options: [{ value: "ACTIVE", label: "Active" }, { value: "INACTIVE", label: "Inactive" }] }]} /><ViewToggle section="owners" view={view} />{canEdit && partnerOptions.length > 1 ? <TransferForm partners={partnerOptions} /> : null}{canCreate ? <OwnerForm companies={companies} /> : null}</>} />
    {!owners.length ? <p className="rounded-lg border bg-white px-3 py-8 text-center text-xs text-[#647386]">No owners or business partners yet.</p> : view === "grid" ? (
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">{paged.rows.map((owner) => { const balance = balances.get(owner.id) ?? 0; return <div key={owner.id} className="flex flex-col rounded-lg border bg-white p-3 text-xs"><Link prefetch={false} href={`/owners/${owner.id}`} className="truncate text-sm font-bold text-[#0d1a2c] hover:text-[#2196f3]">{owner.name}</Link><p className={`mt-1.5 font-mono text-sm font-semibold ${balanceTone(balance)}`}>{money(balance)}</p><div className="mt-2 flex justify-end border-t pt-2">{rowActions(owner)}</div></div>; })}</div>
    ) : (
      <section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[640px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Name</th><th className="px-3 py-2">Phone</th><th className="px-3 py-2 text-right">Companies</th><th className="px-3 py-2 text-right">Balance due</th><th className="px-3 py-2">Status</th>{canEdit || canDelete ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead><tbody>{paged.rows.map((owner) => { const balance = balances.get(owner.id) ?? 0; return <tr key={owner.id} className="border-t hover:bg-[#fafbfc]"><td className="px-3 py-2 font-semibold"><Link prefetch={false} href={`/owners/${owner.id}`} className="hover:text-[#2196f3] hover:underline">{owner.name}</Link></td><td className="whitespace-nowrap px-3 py-2 font-mono">{(owner.phoneNumbers.find((row) => row.isPrimary) ?? owner.phoneNumbers[0])?.phone ?? "-"}</td><td className="px-3 py-2 text-right font-mono">{owner.companyLinks.filter((link) => accessibleIds.has(link.companyId)).length}</td><td className={`px-3 py-2 text-right font-mono font-semibold ${balanceTone(balance)}`}>{money(balance)}</td><td className="px-3 py-2"><StatusBadge tone={owner.status === "ACTIVE" ? "success" : "neutral"}>{owner.status}</StatusBadge></td>{canEdit || canDelete ? <td className="px-3 py-2">{rowActions(owner)}</td> : null}</tr>; })}</tbody></table></div></section>
    )}
    {owners.length ? <div className="mt-2 overflow-hidden rounded-lg border bg-white"><Pagination pathname="/owners" params={{ view, ...filterValues }} page={paged.current} pages={paged.pages} total={paged.total} /></div> : null}
  </>;
}
