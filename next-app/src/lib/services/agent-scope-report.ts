import "server-only";

import { Prisma } from "@prisma/client";

import { filteredRunningBalances } from "@/lib/company-type";
import { db } from "@/lib/db";
import { agentReportShortCaption } from "@/lib/services/agent-report-caption";
import { renderAgentSendCard } from "@/lib/services/agent-report-card";
import { ledgerExportLines, ledgerExportTable } from "@/lib/services/ledger-export";

/**
 * Agents module → WhatsApp reports. One report = one agent in one scope:
 *  - "company": every entry of the agent in that company (all assigned IDs plus entries tied directly to the agent);
 *  - "id": only the entries posted for that one ID (settlements and commissions of that ID), balance recomputed from them.
 * Same caption / card rules as the entries page send, plus each entry's name shown as "AGENT (ID)" (red "AGENT [ID]" when the
 * agent no longer holds that ID). Nothing here sends; callers do.
 */
export type ScopeKind = "company" | "id";
export interface ScopeItem { kind: ScopeKind; companyId: string; identifierId?: string; label: string }

const SETTLEMENT_SOURCES = ["Settlement", "SettlementCommission"];

/** The agent's IDs in one company: assigned = the agent holds it now; unassigned = it only appears in history (closed assignment / settlements). */
export async function agentCompanyIdentifiers(agentId: string, companyIds: string[]) {
  const where = { companyId: { in: companyIds }, deletedAt: null };
  const [current, history, settled] = await Promise.all([
    db.agentIdentifier.findMany({ where: { ...where, OR: [{ agentId }, { agentAssignments: { some: { agentId, effectiveTo: null } } }] }, select: { id: true, value: true, companyId: true }, orderBy: { value: "asc" } }),
    db.agentIdentifier.findMany({ where: { ...where, agentAssignments: { some: { agentId } } }, select: { id: true, value: true, companyId: true }, orderBy: { value: "asc" } }),
    db.settlement.findMany({ where: { agentId, companyId: { in: companyIds }, identifier: { deletedAt: null } }, distinct: ["identifierId"], select: { identifier: { select: { id: true, value: true, companyId: true } } } }),
  ]);
  const byCompany = new Map<string, { id: string; value: string; assigned: boolean }[]>();
  const seen = new Set<string>();
  const add = (row: { id: string; value: string; companyId: string | null }, assigned: boolean) => {
    if (!row.companyId || seen.has(row.id)) return;
    seen.add(row.id);
    byCompany.set(row.companyId, [...(byCompany.get(row.companyId) ?? []), { id: row.id, value: row.value, assigned }]);
  };
  current.forEach((row) => add(row, true));
  [...history, ...settled.map((row) => row.identifier)].forEach((row) => add(row, false));
  for (const [key, rows] of byCompany) byCompany.set(key, [...rows.filter((row) => row.assigned), ...rows.filter((row) => !row.assigned)]);
  return byCompany;
}

/**
 * Balance of each ID for this agent, in ONE grouped query: the sum of closing − opening over the agent's settlement / commission
 * lines posted for that ID. It is exactly the figure the ID-row report shows (filteredRunningBalances' closing). IDs without entries are absent (= 0).
 */
export async function agentIdentifierBalances(agentId: string, companyIds: string[]) {
  const result = new Map<string, number>();
  if (!companyIds.length) return result;
  const rows = await db.$queryRaw<{ identifier_id: string; balance: Prisma.Decimal }[]>(Prisma.sql`
    SELECT s.identifier_id::text AS identifier_id, SUM(l.closing_balance - l.opening_balance) AS balance
    FROM ledger_entry_lines l
    JOIN ledger_entries e ON e.id = l.entry_id AND e.deleted_at IS NULL
    JOIN settlements s ON s.id = e.source_id
    WHERE l.agent_id = ${agentId}::uuid AND l.company_id = ANY(${companyIds}::uuid[]) AND e.source_entity IN ('Settlement', 'SettlementCommission')
    GROUP BY s.identifier_id`);
  for (const row of rows) result.set(row.identifier_id, Number(row.balance.toString()));
  return result;
}

/** Items a header icon reports on: every company of the agent, or every ID the agent holds (IDs tab). `canAccess` hides companies the user cannot see. */
export async function agentScopeItems(agentId: string, which: "companies" | "ids", canAccess: (companyId: string) => Promise<boolean>): Promise<ScopeItem[]> {
  const items: ScopeItem[] = [];
  if (which === "companies") {
    const links = await db.companyAgent.findMany({ where: { agentId, removedAt: null, company: { deletedAt: null } }, select: { companyId: true, company: { select: { name: true } } }, orderBy: { company: { name: "asc" } } });
    for (const link of links) if (await canAccess(link.companyId)) items.push({ kind: "company", companyId: link.companyId, label: link.company.name });
  } else {
    const ids = await db.agentIdentifier.findMany({ where: { deletedAt: null, companyId: { not: null }, OR: [{ agentId }, { agentAssignments: { some: { agentId, effectiveTo: null } } }] }, select: { id: true, value: true, companyId: true }, orderBy: { value: "asc" } });
    for (const id of ids) if (id.companyId && await canAccess(id.companyId)) items.push({ kind: "id", companyId: id.companyId, identifierId: id.id, label: id.value });
  }
  return items;
}

export interface ScopeData {
  agentId: string;
  companyId: string;
  agentName: string;
  agentPhone: string | null;
  companyName: string;
  count: number;
  balance: number;
  caption: string;
  loaded: NonNullable<Awaited<ReturnType<typeof ledgerExportLines>>>;
  closings?: number[];
  names: ({ text: string; red: boolean } | null)[];
}

/** Loads the entries of one scope (null when the agent / company is gone). `count` 0 = nothing to report. */
export async function loadScope(agentId: string, item: ScopeItem): Promise<ScopeData | null> {
  const loaded = await ledgerExportLines(item.companyId, agentId);
  if (!loaded?.agent) return null;
  const agentName = loaded.agent.name;
  const [identifiers, link] = await Promise.all([agentCompanyIdentifiers(agentId, [item.companyId]).then((map) => map.get(item.companyId) ?? []), db.companyAgent.findFirst({ where: { companyId: item.companyId, agentId }, select: { currentBalance: true } })]);
  const assigned = new Map(identifiers.filter((row) => row.assigned).map((row) => [row.id, row.value]));

  const sourceIds = [...new Set(loaded.lines.filter((line) => SETTLEMENT_SOURCES.includes(line.entry.sourceEntity ?? "") && line.entry.sourceId).map((line) => line.entry.sourceId!))];
  const settlements = sourceIds.length ? await db.settlement.findMany({ where: { id: { in: sourceIds } }, select: { id: true, identifierId: true, identifier: { select: { value: true } } } }) : [];
  const bySettlement = new Map(settlements.map((row) => [row.id, { id: row.identifierId, value: row.identifier.value }]));
  const identifierOf = (line: (typeof loaded.lines)[number]) => (SETTLEMENT_SOURCES.includes(line.entry.sourceEntity ?? "") && line.entry.sourceId ? bySettlement.get(line.entry.sourceId) : undefined);

  const lines = item.kind === "id" ? loaded.lines.filter((line) => identifierOf(line)?.id === item.identifierId) : loaded.lines;
  const scoped = { ...loaded, lines };
  let balance = link ? Number(link.currentBalance) : lines.length ? Number(lines[lines.length - 1].closingBalance) : 0;
  let closings: number[] | undefined;
  if (item.kind === "id") {
    const running = filteredRunningBalances(lines.map((line) => ({ id: line.id, openingBalance: Number(line.openingBalance), closingBalance: Number(line.closingBalance) })));
    closings = lines.map((line) => running.byLine.get(line.id)?.closing ?? 0);
    balance = running.closing;
  }
  const names = lines.map((line) => {
    const id = identifierOf(line);
    if (!id) return null;
    const open = assigned.has(id.id);
    return { text: open ? `${agentName} (${id.value})` : `${agentName} [${id.value}]`, red: !open };
  });
  const caption = item.kind === "id"
    ? agentReportShortCaption({ agentName, ids: [item.label], balance, singleId: true })
    : agentReportShortCaption({ agentName, ids: [...assigned.values()], balance });
  return { agentId, companyId: item.companyId, agentName, agentPhone: loaded.agent.phone, companyName: loaded.company.name, count: lines.length, balance, caption, loaded: scoped, closings, names };
}

/** The coloured entries card for one scope: agent name only, newest page of entries, closing balance on the right. */
export async function renderScopeCard(data: ScopeData) {
  const { table } = await ledgerExportTable(data.companyId, data.agentId, data.loaded);
  return renderAgentSendCard({ agentName: data.agentName, balance: data.balance, loaded: data.loaded, table, closings: data.closings, names: data.names });
}

export type StepResult = "sent" | "failed" | "skipped";

/** Runs the steps one after another, waiting `gapMs` after every step that really sent (or failed) so WhatsApp is not flooded. */
export async function runSequential<T>(items: T[], step: (item: T, index: number) => Promise<StepResult>, gapMs: number, sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms))) {
  const tally = { sent: 0, failed: 0, skipped: 0 };
  let wait = false;
  for (const [index, item] of items.entries()) {
    if (wait && gapMs > 0) await sleep(gapMs);
    let result: StepResult;
    try { result = await step(item, index); } catch { result = "failed"; }
    tally[result] += 1;
    wait = result !== "skipped";
  }
  return tally;
}
