import type { Metadata } from "next";
import { SmartFilter } from "@/components/ui/smart-filter";
import Link from "next/link";
import { Building2, ChartNoAxesCombined, FileBarChart, Globe, IdCard, ReceiptText, UserRoundCog, Users } from "lucide-react";

import { PageHeader } from "@/components/ui/page-header";
import { companyScopeFor, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { getBackupHealth } from "@/lib/services/backups";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { signedSettlementTotals } from "@/lib/services/settlement-summary";
import { LinkButton } from "@/components/ui/button";
import { balanceTone, dayStamp } from "@/lib/format";

export const metadata: Metadata = { title: "Dashboard" };

const PAGE_SIZE = 10;
const IST_MS = 5.5 * 3600_000;
const money = (value: unknown) => Math.round(Number(value ?? 0)).toLocaleString("en-IN", { maximumFractionDigits: 0, signDisplay: "negative" });
const count = (value: number) => value.toLocaleString("en-IN");
const quickLinks = [
  ["/companies", "Companies", "companies.read", Building2],
  ["/identifiers", "IDs", "identifiers.read", IdCard],
  ["/agents", "Agents", "agents.read", Users],
  ["/sites", "Sites", "sites.read", Globe],
  ["/owners", "Owners & partners", "owners.read", UserRoundCog],
  ["/settlements", "Settlements", "settlements.read", ChartNoAxesCombined],
  ["/reports", "Reports", "reports.read", FileBarChart],
  ["/expenses", "Expenses", "expenses.read", ReceiptText],
] as const;

/** First day of the current month (IST, the app's day boundary) as a calendar date. */
function monthStart() {
  const now = new Date(Date.now() + IST_MS);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export default async function DashboardPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  await requirePermission("dashboard.read");
  const session = await requireSession();
  const { q = "", page: pageParam } = await searchParams;
  const page = Math.max(1, Number.parseInt(pageParam ?? "1", 10) || 1);
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const access = { deletedAt: null, ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }) };
  // Per-company grants: settlement tiles follow settlements_view, balances and recent activity follow entries_view.
  const settlementAccess = { deletedAt: null, ...(await companyScopeFor("settlements_view")) };
  const entryAccess = { deletedAt: null, ...(await companyScopeFor("entries_view")) };
  const companyWhere = { ...access, ...(q.trim() ? { name: { contains: q.trim(), mode: "insensitive" as const } } : {}) };
  const backupHealth = (await hasPermission("backups.read")) ? await getBackupHealth() : null;
  const [canReadWhatsApp, allowed] = await Promise.all([hasPermission("whatsapp.read"), Promise.all(quickLinks.map(([, , permission]) => hasPermission(permission)))]);
  const start = monthStart();
  const [whatsapp, monthTotals, allTotals, weOwe, theyOwe, pending, companyTotal, companyPage, recent] = await Promise.all([
    canReadWhatsApp ? db.whatsAppConnection.findFirst({ select: { status: true } }) : Promise.resolve(null),
    signedSettlementTotals({ company: settlementAccess, settlementDate: { gte: start } }),
    signedSettlementTotals({ company: settlementAccess }),
    db.companyAgent.aggregate({ where: { removedAt: null, company: entryAccess, agent: { deletedAt: null }, currentBalance: { lt: 0 } }, _sum: { currentBalance: true }, _count: true }),
    db.companyAgent.aggregate({ where: { removedAt: null, company: entryAccess, agent: { deletedAt: null }, currentBalance: { gt: 0 } }, _sum: { currentBalance: true }, _count: true }),
    signedSettlementTotals({ company: settlementAccess, profitDistributedAt: null }),
    db.company.count({ where: companyWhere }),
    db.company.findMany({ where: companyWhere, select: { id: true, name: true, _count: { select: { agents: true, ledgerEntries: { where: { deletedAt: null } } } } }, orderBy: { name: "asc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    db.ledgerEntry.findMany({ where: { deletedAt: null, company: entryAccess }, orderBy: [{ createdAt: "desc" }], take: 15, select: { id: true, entryType: true, entryDate: true, createdAt: true, remarks: true, company: { select: { id: true, name: true } }, lines: { where: { accountType: "AGENT" }, orderBy: { sequence: "asc" }, take: 1, select: { coins: true, agent: { select: { name: true } } } } } }),
  ]);
  const pageBalances = await db.companyAgent.groupBy({ by: ["companyId"], where: { removedAt: null, companyId: { in: companyPage.map((company) => company.id) } }, _sum: { currentBalance: true } });
  const balanceByCompany = new Map(pageBalances.map((row) => [row.companyId, row._sum.currentBalance]));
  const pages = Math.max(1, Math.ceil(companyTotal / PAGE_SIZE));
  const monthLabel = start.toLocaleString("en-US", { month: "short", timeZone: "UTC" }).toUpperCase();
  const tiles: { label: string; main: string; sub: string; tone?: string }[] = [
    { label: `Settlements ${monthLabel}`, main: money(monthTotals.amount), sub: `${count(monthTotals.count)} posted` },
    { label: "Settlements all-time", main: money(allTotals.amount), sub: `${count(allTotals.count)} posted` },
    { label: "Company profit", main: money(allTotals.companyShare), sub: `${monthLabel} ${money(monthTotals.companyShare)}` },
    { label: "We owe agents", main: money(weOwe._sum.currentBalance), sub: `${count(weOwe._count)} balances`, tone: balanceTone(weOwe._sum.currentBalance) },
    { label: "Agents owe us", main: money(theyOwe._sum.currentBalance), sub: `${count(theyOwe._count)} balances`, tone: balanceTone(theyOwe._sum.currentBalance) },
    { label: "Pending profit", main: money(pending.companyShare), sub: `${count(pending.count)} undistributed` },
  ];
  const th = "px-3 py-2 font-semibold";
  return (
    <>
      <PageHeader title="Dashboard" actions={<nav aria-label="Quick links" className="flex flex-wrap gap-1">{quickLinks.filter((_, index) => allowed[index]).map(([href, label, , Icon]) => <LinkButton key={href} href={href} variant="secondary" iconOnly icon={Icon} aria-label={label} title={label} className="!size-8" />)}</nav>} />
      {backupHealth && (backupHealth.stale || backupHealth.failedSince) ? <Link prefetch={false} href="/database" className="mb-3 block truncate rounded-lg border border-[#f0c36d] bg-[#fff4d7] px-3 py-1.5 text-[11px] font-semibold text-[#72500c] sm:text-xs">{backupHealth.failedSince ? "Latest database backup failed." : "No backup in the last 26 hours."}</Link> : null}
      {whatsapp && whatsapp.status !== "CONNECTED" ? <Link prefetch={false} href="/whatsapp" className="mb-3 block truncate rounded-lg border border-[#f0c36d] bg-[#fff4d7] px-3 py-1.5 text-[11px] font-semibold text-[#72500c] sm:text-xs">WhatsApp {whatsapp.status.replaceAll("_", " ").toLowerCase()}</Link> : null}
      <section className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        {tiles.map((tile) => <article key={tile.label} className="min-w-0 rounded-lg border bg-white px-3 py-2"><p className="truncate text-[11px] font-bold uppercase tracking-wide text-[#647386]">{tile.label}</p><p className={`mt-0.5 truncate font-mono text-lg font-semibold ${tile.tone || "text-[#0d1a2c]"}`}>{tile.main}</p><p className="truncate font-mono text-[11px] text-[#647386]">{tile.sub}</p></article>)}
      </section>
      <div className="mt-3 grid gap-3 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <section className="overflow-hidden rounded-lg border bg-white">
          <h2 className="border-b px-3 py-2 text-sm font-bold text-[#0d1a2c]">Recent activity</h2>
          {recent.length ? <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className={th}>Date</th><th className={th}>Company</th><th className={th}>Type</th><th className={th}>Agent</th><th className={`${th} text-right`}>Coins</th><th className={th}>Remarks</th></tr></thead><tbody>{recent.map((entry) => { const line = entry.lines[0]; return <tr key={entry.id} className="border-t"><td className="whitespace-nowrap px-3 py-2">{dayStamp(entry.entryDate, entry.createdAt)}</td><td className="px-3 py-2"><Link prefetch={false} href={`/companies/${entry.company.id}`} className="font-semibold text-[#8a6012] hover:underline">{entry.company.name}</Link></td><td className="px-3 py-2">{entry.entryType.replaceAll("_", " ")}</td><td className="px-3 py-2">{line?.agent?.name ?? "-"}</td><td className="px-3 py-2 text-right font-mono">{line ? money(line.coins) : "-"}</td><td className="max-w-[220px] truncate px-3 py-2 text-[#647386]">{entry.remarks || "-"}</td></tr>; })}</tbody></table></div> : <p className="px-3 py-6 text-center text-xs text-[#647386]">No activity.</p>}
        </section>
        <section className="overflow-hidden rounded-lg border bg-white">
          <div className="flex items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold text-[#0d1a2c]">Company balances</h2><SmartFilter values={q.trim() ? { q } : {}} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Company name" }]} /></div>
          {companyPage.length ? <div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[380px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className={th}>Company</th><th className={`${th} text-right`}>Agents</th><th className={`${th} text-right`}>Entries</th><th className={`${th} text-right`}>Closing balance</th></tr></thead><tbody>{companyPage.map((company) => { const balance = Number(balanceByCompany.get(company.id) ?? 0); return <tr key={company.id} className="border-t"><td className="px-3 py-2 font-semibold"><Link prefetch={false} href={`/companies/${company.id}`} className="text-[#8a6012] hover:underline">{company.name}</Link></td><td className="px-3 py-2 text-right font-mono">{company._count.agents}</td><td className="px-3 py-2 text-right font-mono">{company._count.ledgerEntries}</td><td className={`px-3 py-2 text-right font-mono font-semibold ${balanceTone(balance)}`}>{money(balance)}</td></tr>; })}</tbody></table></div> : <p className="px-3 py-6 text-center text-xs text-[#647386]">No companies.</p>}
          {pages > 1 ? <div className="flex items-center justify-between border-t px-3 py-2 text-xs text-[#647386]"><span>{page} / {pages}</span><span className="flex gap-2">{page > 1 ? <Link prefetch={false} className="rounded-md border px-3 py-1 font-semibold text-[#10233f]" href={`/dashboard?q=${encodeURIComponent(q)}&page=${page - 1}`}>Previous</Link> : null}{page < pages ? <Link prefetch={false} className="rounded-md border px-3 py-1 font-semibold text-[#10233f]" href={`/dashboard?q=${encodeURIComponent(q)}&page=${page + 1}`}>Next</Link> : null}</span></div> : null}
        </section>
      </div>
    </>
  );
}
