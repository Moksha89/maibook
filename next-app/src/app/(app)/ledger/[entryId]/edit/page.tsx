import { isUuid } from "@/lib/validation/common";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui/page-header";
import { companyIdsWithCapability, requireCompanyCapability, requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { EditManualAgentForm, EditTransferForm } from "./edit-form";

export default async function EditLedgerEntryPage({ params }: { params: Promise<{ entryId: string }> }) {
  await requirePermission("ledger.update");
  const { entryId } = await params;
  if (!isUuid(entryId)) notFound();
  const entry = await db.ledgerEntry.findUnique({ where: { id: entryId }, include: { company: { select: { name: true } }, lines: { where: { accountType: "AGENT" }, include: { agent: { select: { name: true } } }, orderBy: { sequence: "asc" } } } });
  const manual = entry?.entryType === "MANUAL_AGENT" && entry.lines.length === 1;
  if (!entry || entry.deletedAt || (!manual && (entry.entryType !== "TRANSACTION" || entry.lines.length !== 2))) notFound();
  await requireCompanyCapability(entry.companyId, "entries_edit");
  const companyIds = await companyIdsWithCapability("entries_edit");
  const companies = await db.company.findMany({
    where: { deletedAt: null, status: "ACTIVE", ...(companyIds ? { id: { in: companyIds } } : {}) },
    select: { id: true, name: true, agents: { where: { removedAt: null }, select: { agent: { select: { id: true, name: true } } }, orderBy: { agent: { name: "asc" } } } },
    orderBy: { name: "asc" },
  });
  const options = companies.map((company) => ({ id: company.id, name: company.name, agents: company.agents.map(({ agent }) => agent) }));
  if (manual) return <><PageHeader title="Edit manual allocation" /><EditManualAgentForm companies={options} entry={{ id: entry.id, companyId: entry.companyId, agentId: entry.lines[0].agentId!, amount: entry.lines[0].coins.toString(), entryDate: entry.entryDate.toISOString().slice(0, 10), remarks: entry.remarks || "" }} /></>;
  const sender = entry.lines.find((line) => line.coins.isNegative()) || entry.lines[0];
  const receiver = entry.lines.find((line) => line.id !== sender.id)!;
  return <><PageHeader title="Edit transfer" /><EditTransferForm companies={options} entry={{ id: entry.id, companyId: entry.companyId, senderAgentId: sender.agentId!, receiverAgentId: receiver.agentId!, coins: sender.coins.abs().toString(), rate: sender.rate.toString(), entryDate: entry.entryDate.toISOString().slice(0, 10), remarks: entry.remarks || "" }} /></>;
}
