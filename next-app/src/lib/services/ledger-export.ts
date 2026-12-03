import "server-only";

import { db } from "@/lib/db";
import { dayStamp } from "@/lib/format";
import { ledgerCounterpartyName } from "@/lib/ledger/counterparty-name";

export function ledgerFileSafe(value: string) { return value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "ledger"; }

/** Ledger lines for the company (optionally one agent), oldest first: the rows every ledger export starts from. */
export async function ledgerExportLines(companyId: string, agentId?: string) {
  const company = await db.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { name: true } });
  if (!company) return null;
  const agent = agentId ? await db.agent.findUnique({ where: { id: agentId }, select: { name: true, phone: true } }) : null;
  const lines = await db.ledgerEntryLine.findMany({
    where: { companyId, entry: { deletedAt: null }, ...(agentId ? { agentId } : {}) },
    include: { agent: { select: { name: true } }, upline: { select: { name: true } }, entry: { select: { entryDate: true, createdAt: true, remarks: true, entryType: true, reference: true, sourceEntity: true, sourceId: true } } },
    orderBy: [{ entry: { entryDate: "asc" } }, { createdAt: "asc" }, { sequence: "asc" }],
    take: 50_000,
  });
  const name = ledgerFileSafe(`${company.name}${agent ? `-${agent.name}` : ""}-ledger`);
  return { company, agent, lines, name };
}

/** The table the PDF and PNG exports render (same rows the PNG button downloads). */
export async function ledgerExportTable(companyId: string, agentId: string | undefined, loaded: NonNullable<Awaited<ReturnType<typeof ledgerExportLines>>>) {
  const { company, agent, lines } = loaded;
  const others = await db.ledgerEntryLine.findMany({ where: { entryId: { in: [...new Set(lines.map((line) => line.entryId))] } }, select: { id: true, entryId: true, agentId: true, agent: { select: { name: true } }, upline: { select: { name: true } } } });
  const byEntry = new Map<string, typeof others>();
  for (const other of others) byEntry.set(other.entryId, [...(byEntry.get(other.entryId) ?? []), other]);
  const label = (line: { agent: { name: string } | null; upline: { name: string } | null; entry?: { entryType: string } }) => line.entry?.entryType === "SETTLEMENT" ? "Company" : (line.agent?.name ?? line.upline?.name ?? "Company");
  // Rate keeps two decimals like the entries card (a whole-number format turned 0.4 into "0" and 0.95 into "1").
  const fmt = (value: { toString(): string }) => Number(value.toString()).toLocaleString("en-IN", { maximumFractionDigits: 0, signDisplay: "negative" });
  const rows = lines.map((line) => {
    const counterparty = line.entry.entryType === "SETTLEMENT" ? "Company" : agentId ? ledgerCounterpartyName(line, byEntry.get(line.entryId) ?? [], line.entry.entryType, company.name) : "";
    return [dayStamp(line.entry.entryDate, line.entry.createdAt), counterparty || label(line), line.entry.remarks ?? "", fmt(line.coins), line.rate.toFixed(2), fmt(line.credit), fmt(line.debit), fmt(line.closingBalance)];
  });
  const balance = agentId ? (await db.companyAgent.findFirst({ where: { companyId, agentId }, select: { currentBalance: true } }))?.currentBalance : (await db.companyAgent.aggregate({ where: { companyId, removedAt: null }, _sum: { currentBalance: true } }))._sum.currentBalance;
  const table = { title: agent ? `${agent.name} ledger entries` : `${company.name} ledger entries`, subtitle: `${company.name} · Closing balance ${fmt(balance ?? 0)} · ${rows.length} entries`, columns: ["Date", "Name", "Remarks", "Coins", "Rate", "Credit", "Debit", "Balance"], rows };
  return { table, balance: Number((balance ?? 0).toString()), fmt };
}
