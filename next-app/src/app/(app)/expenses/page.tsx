import type { Metadata } from "next";
import Link from "next/link";

import { SmartFilter } from "@/components/ui/smart-filter";
import { Pagination } from "@/components/ui/pagination";
import { LinkButton } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { companyScopeFor, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { companyPnl } from "@/lib/services/expenses";
import { pageRows } from "@/lib/paging";
import { balanceTone, whole } from "@/lib/format";

export const metadata: Metadata = { title: "Expenses" };

const money = (value: number) => Number(whole(value)).toLocaleString("en-IN");

/** Expense module home: every company the user can access, with its expense total and final PNL. */
export default async function ExpensesPage({ searchParams }: { searchParams: Promise<{ q?: string; page?: string }> }) {
  // Expenses are reachable with the Expenses read permission, or with delete alone (an Employee who may delete expenses needs to reach them);
  // only companies where the grant allows viewing entries (or, with delete alone, deleting expenses) are listed. Profit and PNL need the read permission.
  const canRead = await hasPermission("expenses.read");
  if (!canRead) await requirePermission("expenses.delete");
  const { q = "", page } = await searchParams;
  const companies = await db.company.findMany({
    where: { deletedAt: null, ...(await companyScopeFor(canRead ? "entries_view" : "expenses_delete")), ...(q.trim() ? { name: { contains: q.trim(), mode: "insensitive" as const } } : {}) },
    select: { id: true, name: true, status: true },
    orderBy: { name: "asc" },
    take: 200,
  });
  const pnl = await companyPnl(companies.map((company) => company.id));
  const totals = [...pnl.values()].reduce((sum, row) => ({ profit: sum.profit + row.profit, expenses: sum.expenses + row.expenses, finalPnl: sum.finalPnl + row.finalPnl }), { profit: 0, expenses: 0, finalPnl: 0 });
  const paged = pageRows(companies, page);

  return (
    <>
      <PageHeader title="Expenses" />
      <section className="overflow-hidden rounded-lg border bg-white">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2">
          <h2 className="text-sm font-bold">Companies</h2>
          <SmartFilter values={q.trim() ? { q } : {}} fields={[{ name: "q", label: "Search", type: "search", placeholder: "Company name" }]} />
        </div>
        <div className="overflow-x-auto">
          <table data-nofilter className="w-full min-w-[640px] text-left text-xs">
            <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Company</th><th className="px-3 py-2 text-right">Entries</th>{canRead ? <th className="px-3 py-2 text-right">Company profit</th> : null}<th className="px-3 py-2 text-right">Expenses</th>{canRead ? <th className="px-3 py-2 text-right">Final PNL</th> : null}<th className="px-3 py-2 text-right">Actions</th></tr></thead>
            <tbody>{paged.rows.map((company) => { const row = pnl.get(company.id)!; return <tr key={company.id} className="border-t hover:bg-[#fafbfc]"><td className="px-3 py-2 font-semibold"><Link prefetch={false} href={`/expenses/${company.id}`} className="text-[#8a6012] hover:underline">{company.name}</Link></td><td className="px-3 py-2 text-right font-mono">{row.expenseCount}</td>{canRead ? <td className="px-3 py-2 text-right font-mono">{money(row.profit)}</td> : null}<td className="px-3 py-2 text-right font-mono">{money(row.expenses)}</td>{canRead ? <td className={`px-3 py-2 text-right font-mono font-semibold ${balanceTone(row.finalPnl)}`}>{money(row.finalPnl)}</td> : null}<td className="px-3 py-2"><div className="flex justify-end"><LinkButton href={`/expenses/${company.id}`} size="xs" iconOnly variant="secondary">Open expenses</LinkButton></div></td></tr>; })}</tbody>
            {companies.length > 1 ? <tfoot className="border-t-2 bg-[#fffaf0] font-semibold"><tr><td className="px-3 py-2">Total</td><td className="px-3 py-2 text-right font-mono">{[...pnl.values()].reduce((sum, row) => sum + row.expenseCount, 0)}</td>{canRead ? <td className="px-3 py-2 text-right font-mono">{money(totals.profit)}</td> : null}<td className="px-3 py-2 text-right font-mono">{money(totals.expenses)}</td>{canRead ? <td className={`px-3 py-2 text-right font-mono ${balanceTone(totals.finalPnl)}`}>{money(totals.finalPnl)}</td> : null}<td /></tr></tfoot> : null}
          </table>
        </div>
        {!companies.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No companies match this view.</p> : null}
        <Pagination pathname="/expenses" params={{ q }} page={paged.current} pages={paged.pages} total={paged.total} />
      </section>
    </>
  );
}
