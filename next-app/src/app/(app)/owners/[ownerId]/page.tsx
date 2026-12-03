import { isUuid } from "@/lib/validation/common";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { StatusBadge } from "@/components/ui/status-badge";
import { LinkButton } from "@/components/ui/button";
import { ActionButton } from "@/components/ui/action-button";
import { requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { partnerCapabilities, visiblePartnerWhere } from "@/lib/auth/partner-access";
import { CAPABILITY_KEYS as PARTNER_CAPABILITY_KEYS } from "@/lib/auth/partner-grants";
import { loadPartnerLedger } from "@/lib/services/partner-ledger";
import { PartnerReportLinks } from "../report-links";
import { PartnerWhatsAppButton } from "./partner-whatsapp-button";
import { AssignCompanyForm, EditOwnerForm } from "../owner-form";
import { deleteOwnerEntryAction, unassignOwnerCompanyAction } from "../actions";
import { OwnerEntryBar } from "./owner-entry-bar";
import { EditOwnerEntryForm } from "./edit-owner-entry-form";
import { TransferForm } from "../transfer-form";
import { Tabs } from "@/components/ui/tabs";
import { Pagination } from "@/components/ui/pagination";
import { EntryScopeTabs } from "@/components/ui/entry-scope-tabs";
import { balanceTone, dayStamp } from "@/lib/format";
import { pageRows } from "@/lib/paging";

const money = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 0, signDisplay: "negative" });
const tone = (value: number) => balanceTone(value);

export default async function OwnerPage({ params, searchParams }: { params: Promise<{ ownerId: string }>; searchParams: Promise<{ tab?: string; deleted?: string; page?: string }> }) {
  await requirePermission("owners.read");
  const { ownerId } = await params;
  if (!isUuid(ownerId)) notFound();
  const query = await searchParams;
  let tab = query.tab === "entries" ? "entries" : "companies";
  const showDeleted = query.deleted === "1";
  const caps = await partnerCapabilities(ownerId);
  // None = no grant on this partner: the page does not exist for this user (same as a company they cannot see).
  if (!PARTNER_CAPABILITY_KEYS.some((key) => caps[key])) notFound();
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const access = superAdmin ? {} : { userAccess: { some: { userId: session.userId } } };
  const accessible = await db.company.findMany({ where: { deletedAt: null, ...access }, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const data = await loadPartnerLedger(ownerId, accessible);
  if (!data) notFound();
  const { owner, companies, free, ledger, deletedRows, totalProfit, paid, received, balance } = data;
  const [partners, canSendWhatsApp] = await Promise.all([
    db.owner.findMany({ where: await visiblePartnerWhere(), select: { id: true, name: true }, orderBy: { name: "asc" } }),
    Promise.resolve(caps.reports_send && caps.entries_view),
  ]);
  const canEditProfile = caps.profile_edit;
  const canCreateEntries = caps.entries_create;
  const canEditEntries = caps.entries_edit;
  const canDeleteEntries = caps.entries_delete;
  const entryActions = canEditEntries || canDeleteEntries;
  const showCompanies = caps.profile_view;
  const showEntries = caps.entries_view;
  if (tab === "companies" && !showCompanies && showEntries) tab = "entries";
  if (tab === "entries" && !showEntries && showCompanies) tab = "companies";
  const visibleLedger = showDeleted ? deletedRows : ledger;
  const pagedLedger = pageRows(visibleLedger, query.page);
  const pagedCompanies = pageRows(companies, query.page);
  const phone = owner.phoneNumbers.map((item) => item.phone).join(", ");
  const stat = (label: string, value: number, className = "") => <div className="rounded-lg border bg-white px-3 py-2"><p className="text-[10px] font-bold uppercase tracking-wide text-[#647386]">{label}</p><p className={`mt-0.5 font-mono text-sm font-semibold ${className}`}>{money(value)}</p></div>;

  return <>
    {/* Partner header (mirrors the agent page): name with the edit pencil beside it, contact line under it; report downloads, WhatsApp, back and status on the right. */}
    <div className="mb-3 flex min-h-9 items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="flex items-center gap-1.5">
          <h1 className="min-w-0 truncate text-base font-bold tracking-[-0.01em] text-[#0d1a2c] sm:text-lg">{owner.name}</h1>
          {canEditProfile ? <EditOwnerForm label={`Edit ${owner.name}`} triggerClassName="!size-7" owner={{ id: owner.id, name: owner.name, email: owner.email ?? "", phone: owner.phoneNumbers[0]?.phone ?? "" }} /> : null}
        </div>
        <p className="mt-0.5 text-xs text-[#647386]">Phone {phone || "-"} · Email {owner.email || "-"}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
        {caps.reports_view && showEntries ? <PartnerReportLinks owner={{ id: owner.id, name: owner.name }} /> : null}
        {canSendWhatsApp ? <PartnerWhatsAppButton ownerId={owner.id} ownerName={owner.name} /> : null}
        <LinkButton href="/owners" iconOnly icon={ArrowLeft} aria-label="Back to owners" title="Back to owners" className="!size-7 [&_svg]:!size-3.5" />
        <StatusBadge tone={owner.status === "ACTIVE" ? "success" : "neutral"}>{owner.status}</StatusBadge>
      </div>
    </div>
    <div className="mb-3 grid grid-cols-2 gap-2 lg:grid-cols-4">{stat("Profit share", totalProfit, "")}{stat("Paid to partner", paid, "")}{stat("Received from partner", received, "")}{stat("Balance due", balance, tone(balance))}</div>

    <Tabs label="Owner sections" className="mb-3" active={tab} items={[...(showCompanies ? [{ key: "companies", label: `Companies (${companies.length})`, href: `/owners/${owner.id}?tab=companies` }] : []), ...(showEntries ? [{ key: "entries", label: `Entries (${ledger.length})`, href: `/owners/${owner.id}?tab=entries` }] : [])]} />

    {tab === "companies" && showCompanies ? <section className="overflow-hidden rounded-lg border bg-white">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">Companies</h2>{canEditProfile ? <span className="[&_button]:!size-7 [&_button_svg]:!size-3.5"><AssignCompanyForm ownerId={owner.id} ownerName={owner.name} companies={free} /></span> : null}</div>
      <div className="overflow-x-auto"><table className="w-full min-w-[360px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2 text-right">Share</th>{canEditProfile ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead>
      <tbody>{pagedCompanies.rows.map((row) => <tr key={row.id} className="border-t"><td className="px-3 py-2 font-semibold"><Link prefetch={false} href={`/companies/${row.id}`} className="hover:text-[#2196f3] hover:underline">{row.name}</Link></td><td className="px-3 py-2 text-right font-mono">{row.percentage.toFixed(2)}%</td>{canEditProfile ? <td className="px-3 py-2"><div className="flex justify-end"><ActionButton action={unassignOwnerCompanyAction} fields={{ ownerId: owner.id, companyId: row.id }} label="Unassign" danger confirmMessage={`Unassign ${owner.name} from ${row.name}?`} /></div></td> : null}</tr>)}</tbody></table></div>
      {!companies.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">Not assigned to any company yet.</p> : null}
      <Pagination pathname={`/owners/${owner.id}`} params={{ tab: "companies" }} page={pagedCompanies.current} pages={pagedCompanies.pages} total={pagedCompanies.total} />
    </section> : null}

    {tab === "entries" && showEntries ? <><EntryScopeTabs pathname={`/owners/${owner.id}`} params={{ tab: "entries" }} deleted={showDeleted} /><section className="overflow-hidden rounded-lg border bg-white">
      <div className="flex items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">{showDeleted ? "Deleted entries" : "Entries"}</h2><div className="flex items-center gap-2">{canCreateEntries && partners.length > 1 ? <TransferForm partners={partners} defaultFromId={owner.id} /> : null}<span className="shrink-0 rounded-full border border-[#d5dbe6] bg-[#f7f8fa] px-3 py-1 text-xs text-[#647386]">Balance due <b className={`ml-1 font-mono text-sm ${tone(balance)}`}>{money(balance)}</b></span></div></div>
      <div className="overflow-x-auto"><table className="w-full min-w-[860px] text-left text-xs"><thead className="bg-[#ffeebb] text-[#152235]"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Company</th><th className="px-3 py-2">ID</th><th className="px-3 py-2">Remarks</th><th className="px-3 py-2 text-right">Amount</th><th className="px-3 py-2 text-right">Partner share</th><th className="px-3 py-2 text-right">Balance</th>{entryActions && !showDeleted ? <th className="px-3 py-2 text-right">Actions</th> : null}</tr></thead>
      <tbody>{pagedLedger.rows.map((row) => <tr key={`${row.kind}-${row.id}`} className={`cursor-default border-t border-white hover:brightness-95 ${Number(row.ownerShare) < 0 ? "bg-[#f8d7da]" : "bg-[#fff3cd]"}`}><td className="whitespace-nowrap px-3 py-2">{row.kind === "payment" && !row.isTransfer ? null : dayStamp(row.date, row.createdAt)}</td><td className="px-3 py-2">{row.companyName}</td><td className="px-3 py-2 font-mono font-semibold">{row.idValue}</td><td className="px-3 py-2">{row.remarks || "-"}</td><td className="px-3 py-2 text-right font-mono font-semibold">{money(row.amount)}</td><td className="px-3 py-2 text-right font-mono">{money(row.ownerShare)}</td><td className={`px-3 py-2 text-right font-mono font-semibold ${tone(row.balance)}`}>{money(row.balance)}</td>{entryActions && !showDeleted ? <td className="px-3 py-2"><div className="flex justify-end gap-1">{row.kind === "payment" ? <>{!canEditEntries ? null : row.isTransfer ? <TransferForm partners={partners} defaultFromId={owner.id} entry={{ id: row.id, fromOwnerId: row.fromOwnerId, toOwnerId: row.toOwnerId, amount: String(Math.round(row.amount)), remarks: row.remarks === "INTERNAL TRANSFER" ? "" : row.remarks, direction: row.direction }} /> : <EditOwnerEntryForm entry={{ id: row.id, ownerId: owner.id, direction: row.direction === "RECEIVED" ? "RECEIVED" : "PAID", amount: String(Math.round(row.amount)), remarks: row.remarks === "PAID TO PARTNER" || row.remarks === "RECEIVED FROM PARTNER" ? "" : row.remarks }} />}{canDeleteEntries ? <ActionButton action={deleteOwnerEntryAction} fields={{ entryId: row.id }} label="Delete" danger confirmMessage={row.isTransfer ? "Delete this transfer from both partners?" : "Delete this partner entry?"} /> : null}</> : null}</div></td> : null}</tr>)}</tbody></table></div>
      {!visibleLedger.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">{showDeleted ? "Nothing deleted." : "No entries yet."}</p> : null}
      <Pagination pathname={`/owners/${owner.id}`} params={{ tab: "entries", deleted: showDeleted ? "1" : undefined }} page={pagedLedger.current} pages={pagedLedger.pages} total={pagedLedger.total} />
    </section>
    {canCreateEntries && !showDeleted ? <OwnerEntryBar ownerId={owner.id} /> : null}
    </> : null}
  </>;
}
