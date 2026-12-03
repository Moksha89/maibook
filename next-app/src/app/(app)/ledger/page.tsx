import { randomUUID } from "node:crypto";
import { SmartFilter } from "@/components/ui/smart-filter";
import type { Metadata } from "next";

import { FormModal } from "@/components/ui/form-modal";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { EntryScopeTabs } from "@/components/ui/entry-scope-tabs";
import { companyIdsWithCapability, companyScopeFor, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { deleteLedgerEntryAction, restoreLedgerEntryAction } from "./actions";
import { TransferForm } from "./transfer-form";
import { QuickEntryBar } from "./quick-entry-bar";
import { EntryRow } from "./entry-row";
import { Button, LinkButton } from "@/components/ui/button";
import { whole, balanceTone, stamp, dayStamp } from "@/lib/format";
import { pageRows } from "@/lib/paging";
import { ledgerCounterpartyName } from "@/lib/ledger/counterparty-name";

export const metadata: Metadata = { title: "Ledger" };

export default async function LedgerPage({ searchParams }: { searchParams: Promise<{ companyId?: string; deleted?: string; page?: string }> }) {
  await requirePermission("ledger.read");
  const session = await requireSession();
  const { companyId, deleted, page } = await searchParams;
  const showDeleted = deleted === "1";
  // Per-company grants: only companies where the user may VIEW entries are listed; create / edit / delete are narrowed per company too.
  const [viewScope, createIds, editIds, deleteIds] = await Promise.all([companyScopeFor("entries_view"), companyIdsWithCapability("entries_create"), companyIdsWithCapability("entries_edit"), companyIdsWithCapability("entries_delete")]);
  const [canCreateRole, canDelete, canUpdate, companies] = await Promise.all([
    hasPermission("ledger.create"),
    hasPermission("ledger.delete"),
    hasPermission("ledger.update"),
    db.company.findMany({ where: { deletedAt: null, status: "ACTIVE", ...viewScope }, include: { agents: { where: { removedAt: null }, include: { agent: { select: { id: true, name: true } } }, orderBy: { agent: { name: "asc" } } } }, orderBy: { name: "asc" } }),
  ]);
  const canCreate = canCreateRole && (createIds === null || createIds.length > 0);
  // The entry bar also shows for modify / delete alone (each part follows its own toggle).
  const barCreateIds = canCreateRole ? createIds : [];
  const barEditIds = canUpdate ? editIds : [];
  const barDeleteIds = canDelete ? deleteIds : [];
  const canBar = canCreate || (barEditIds === null || barEditIds.length > 0) || (barDeleteIds === null || barDeleteIds.length > 0);
  const allowedCompanyIds = companies.map((company) => company.id);
  const selectedCompanyId = companyId && allowedCompanyIds.includes(companyId) ? companyId : undefined;
  const entryWhere = { companyId: selectedCompanyId ? selectedCompanyId : { in: allowedCompanyIds } };
  const [entries, deletedEntries] = await Promise.all([
    showDeleted ? Promise.resolve([]) : db.ledgerEntry.findMany({ where: { deletedAt: null, ...entryWhere }, include: { company: { select: { name: true, currency: true } }, lines: { include: { agent: { select: { name: true } } }, orderBy: { sequence: "asc" } } }, orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }] }),
    showDeleted ? db.ledgerEntry.findMany({ where: { deletedAt: { not: null }, entryType: { in: ["TRANSACTION", "MANUAL_AGENT"] }, ...entryWhere }, include: { company: { select: { name: true } }, lines: { where: { accountType: "AGENT" }, include: { agent: { select: { name: true } } }, orderBy: { sequence: "asc" } } }, orderBy: { deletedAt: "desc" } }) : Promise.resolve([]),
  ]);
  const creatable = companies.filter((company) => createIds === null || createIds.includes(company.id));
  const formCompanies = creatable.map((company) => ({ id: company.id, name: company.name, defaultRate: company.defaultRate?.toString() ?? null, agents: company.agents.map(({ agent }) => agent) }));
  const barScope = companies.filter((company) => createIds === null || createIds.includes(company.id) || (canUpdate && (editIds === null || editIds.includes(company.id))) || (canDelete && (deleteIds === null || deleteIds.includes(company.id))));
  const quickCompanies = barScope.map((company) => ({ id: company.id, name: company.name, defaultRate: company.defaultRate?.toString() ?? null, agents: company.agents.map(({ agent, currentBalance }) => ({ id: agent.id, name: agent.name, balance: currentBalance.toString() })) }));
  const remarkOptions = [...new Set(entries.map((entry) => entry.remarks?.trim()).filter((value): value is string => Boolean(value)))].slice(0, 300);
  const pagedEntries = pageRows(entries, page);
  const pagedDeleted = pageRows(deletedEntries, page);

  return <>
    <PageHeader title="Ledger" actions={canCreate && formCompanies.length ? <FormModal trigger="Add entry" title="Create ledger entry" size="xl"><TransferForm companies={formCompanies} initialIdempotencyKey={randomUUID()} /></FormModal> : null} />
    <EntryScopeTabs pathname="/ledger" params={{ companyId: selectedCompanyId }} deleted={showDeleted} />
    {showDeleted ? null : (<section className="mt-3 overflow-hidden rounded-lg border bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">Latest entries</h2><SmartFilter values={selectedCompanyId ? { companyId: selectedCompanyId } : {}} fields={[{ name: "companyId", label: "Company", type: "select", options: companies.map((company) => ({ value: company.id, label: company.name })) }]} /></div>
      <div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[1040px] text-left text-xs"><thead className="bg-[#ffeebb] text-[#152235]"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Company</th><th className="px-3 py-2">Agent</th><th className="px-3 py-2 text-right" title="Units moved (coins)">Coins</th><th className="px-3 py-2 text-right" title="Money per coin">Rate</th><th className="px-3 py-2 text-right" title="Money received = coins × rate">Credit (amount)</th><th className="px-3 py-2 text-right" title="Money paid = coins × rate">Debit (amount)</th><th className="px-3 py-2 text-right" title="Running balance in coins, not money">Coin balance</th><th className="px-3 py-2">Remarks</th></tr></thead><tbody>{entries.flatMap((entry) => entry.lines.map((line, index) => <EntryRow key={line.id} data={{ entryId: entry.id, lineId: line.id, editable: entry.entryType === "TRANSACTION" && entry.lines.filter((other) => other.agentId).length === 2 && Boolean(line.agentId), deleted: false, modified: false, counterparty: ledgerCounterpartyName(line, entry.lines, entry.entryType, entry.company.name, entry.sourceEntity), coins: line.coins.toString(), rate: line.rate.toString(), remarks: entry.remarks ?? "", entryDate: entry.entryDate.toISOString().slice(0, 10) , companyId: entry.companyId, ownerAgentId: line.agentId ?? undefined, counterpartyAgentId: entry.lines.find((other) => other.id !== line.id && other.agentId)?.agentId ?? undefined }} className={Number(line.debit) > 0 ? "bg-[#f8d7da]" : "bg-[#fff3cd]"}><td className="px-3 py-2">{index === 0 ? dayStamp(entry.entryDate, entry.createdAt) : ""}</td><td className="px-3 py-2">{index === 0 ? entry.company.name : ""}</td><td className="px-3 py-2 font-semibold">{entry.entryType === "SETTLEMENT" ? "Company" : (line.agent?.name ?? line.accountType)}</td><td className={"px-3 py-2 text-right font-mono"}>{whole(line.coins)}</td><td className="px-3 py-2 text-right font-mono">{line.rate.toFixed(4)}</td><td className="px-3 py-2 text-right font-mono">{line.credit.isZero() ? "-" : whole(line.credit)}</td><td className="px-3 py-2 text-right font-mono">{line.debit.isZero() ? "-" : whole(line.debit)}</td><td className={`px-3 py-2 text-right font-mono font-semibold ${balanceTone(line.closingBalance)}`}>{whole(line.closingBalance)}</td><td className="max-w-48 truncate px-3 py-2 text-[#647386]">{index === 0 ? entry.remarks || "-" : ""}</td></EntryRow>))}</tbody></table></div>
      {!entries.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No ledger entries match this view.</p> : null}
      <Pagination pathname="/ledger" params={{ companyId: selectedCompanyId }} page={pagedEntries.current} pages={pagedEntries.pages} total={pagedEntries.total} />
    </section>
    )}
    {showDeleted ? <section className="overflow-hidden rounded-lg border bg-white"><div className="flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2"><h2 className="text-sm font-bold">Deleted entries</h2><SmartFilter keep={{ deleted: "1" }} values={selectedCompanyId ? { companyId: selectedCompanyId } : {}} fields={[{ name: "companyId", label: "Company", type: "select", options: companies.map((company) => ({ value: company.id, label: company.name })) }]} /></div><div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[760px] text-left text-xs"><thead className="bg-[#f4f6f8]"><tr><th className="px-3 py-2">Date</th><th className="px-3 py-2">Company</th><th className="px-3 py-2">Agents</th><th className="px-3 py-2">Deleted</th><th className="px-3 py-2 text-right">Action</th></tr></thead><tbody>{pagedDeleted.rows.map((entry) => <tr key={entry.id} className="border-t"><td className="px-3 py-2">{dayStamp(entry.entryDate, entry.createdAt)}</td><td className="px-3 py-2">{entry.company.name}</td><td className="px-3 py-2">{entry.lines.map((line) => line.agent?.name || line.accountType).join(" / ")}</td><td className="px-3 py-2">{stamp(entry.deletedAt)}</td><td className="px-3 py-2 text-right">{canUpdate && (editIds === null || editIds.includes(entry.companyId)) ? <form autoComplete="off" action={restoreLedgerEntryAction}><input type="hidden" name="entryId" value={entry.id} /><input type="hidden" name="companyId" value={entry.companyId} /><Button type="submit" size="xs" iconOnly variant="secondary">Restore and recalculate</Button></form> : null}</td></tr>)}</tbody></table></div>{!deletedEntries.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No deleted entries.</p> : null}<Pagination pathname="/ledger" params={{ companyId: selectedCompanyId, deleted: "1" }} page={pagedDeleted.current} pages={pagedDeleted.pages} total={pagedDeleted.total} /></section> : null}
    {!showDeleted && canBar && quickCompanies.length ? <QuickEntryBar createCompanyIds={barCreateIds} editCompanyIds={barEditIds} deleteCompanyIds={barDeleteIds} key={selectedCompanyId ?? "all"} companies={selectedCompanyId ? quickCompanies.filter((company) => company.id === selectedCompanyId) : quickCompanies} remarkOptions={remarkOptions} initialIdempotencyKey={randomUUID()} /> : null}
  </>;
}
