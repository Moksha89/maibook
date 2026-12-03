import "server-only";

import { db } from "@/lib/db";
import { summarizeSettlementProfit } from "@/lib/domain/finance";
import { shareAt } from "@/lib/services/owner-share-history";
import { includePartnerShareRow, partnerBalanceDue, partnerEntryShare, partnerRunningBalances, partnerTransferView } from "@/lib/services/partner-entries";

/**
 * One partner's books as the partner page shows them (moved out of the page so the page, the partner report downloads and the partner
 * WhatsApp send all use the same numbers): profit share per company (share % in force at each settlement / expense), payments and
 * transfers, the running balance (newest first) and the deleted entries. Only companies in `accessible` are counted.
 */
export async function loadPartnerLedger(ownerId: string, accessible: { id: string; name: string }[]) {
  const owner = await db.owner.findUnique({ where: { id: ownerId }, include: { phoneNumbers: true, companyLinks: { include: { company: { select: { id: true, name: true } } }, orderBy: { company: { name: "asc" } } }, entries: { include: { company: { select: { name: true } } }, orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }] } } });
  if (!owner) return null;
  const accessibleIds = new Set(accessible.map((company) => company.id));
  const shareholders = await db.shareholder.findMany({ where: { deletedAt: null, normalizedName: owner.normalizedName, companyId: { in: [...accessibleIds] } }, include: { company: { select: { id: true, name: true } } }, orderBy: { company: { name: "asc" } } });
  const historyAll = await db.ownerShareHistory.findMany({ where: { ownerId: owner.id, companyId: { in: [...accessibleIds] } }, orderBy: { effectiveFrom: "asc" } });
  const companyIds = new Set<string>([
    ...owner.companyLinks.filter((link) => accessibleIds.has(link.companyId)).map((link) => link.companyId),
    ...shareholders.map((shareholder) => shareholder.companyId),
    ...historyAll.map((row) => row.companyId),
  ]);

  const companyRecords = companyIds.size ? await db.company.findMany({ where: { id: { in: [...companyIds] } }, select: { id: true, name: true }, orderBy: { name: "asc" } }) : [];
  const settlements = companyIds.size ? await db.settlement.findMany({ where: { companyId: { in: [...companyIds] }, status: "POSTED" }, select: { id: true, companyId: true, createdAt: true, settlementDate: true, remarks: true, amount: true, absoluteAmount: true, agentShare: true, uplineShare: true, companyShare: true, identifier: { select: { value: true } } } }) : [];
  const expenses = companyIds.size ? await db.expense.findMany({ where: { companyId: { in: [...companyIds] }, deletedAt: null }, select: { id: true, companyId: true, createdAt: true, expenseDate: true, category: true, remarks: true, amount: true } }) : [];
  const settlementRows: { id: string; date: Date; createdAt: Date; companyName: string; idValue: string; remarks: string; amount: number; ownerShare: number }[] = [];
  const companies = companyRecords.map((company) => {
    const shareholder = shareholders.find((row) => row.companyId === company.id && row.status === "ACTIVE") ?? shareholders.find((row) => row.companyId === company.id);
    const link = owner.companyLinks.find((row) => row.companyId === company.id);
    const percentage = Number((shareholder ?? link)?.percentage.toString() ?? 0);
    const linkHistory = historyAll.filter((row) => row.companyId === company.id);
    let companyProfit = 0;
    let ownerProfit = 0;
    // Each settlement uses the share % in force when it was posted. Settlements before the partner joined count as 0.
    for (const row of settlements.filter((item) => item.companyId === company.id)) {
      const profit = Number(summarizeSettlementProfit([{ amount: row.amount.toString(), absoluteAmount: row.absoluteAmount.toString(), agentShare: row.agentShare.toString(), uplineShare: row.uplineShare.toString(), companyShare: row.companyShare.toString() }]).companyProfit.toString());
      companyProfit += profit;
      const percent = shareAt(linkHistory, row.createdAt, 0);
      const share = -((profit * percent) / 100) || 0;
      ownerProfit += share;
      if (includePartnerShareRow(percent)) settlementRows.push({ id: row.id, date: row.settlementDate, createdAt: row.createdAt, companyName: company.name, idValue: row.identifier.value, remarks: row.remarks ?? "", amount: Number(row.amount.toString()), ownerShare: share });
    }
    let companyExpenses = 0;
    for (const row of expenses.filter((item) => item.companyId === company.id)) {
      const amount = Number(row.amount.toString());
      const percent = shareAt(linkHistory, row.createdAt, 0);
      const share = (amount * percent) / 100;
      companyExpenses += amount;
      ownerProfit += share;
      if (includePartnerShareRow(percent)) settlementRows.push({ id: row.id, date: row.expenseDate, createdAt: row.createdAt, companyName: company.name, idValue: "-", remarks: `EXPENSE ${row.category}${row.remarks ? `: ${row.remarks}` : ""}`, amount: -amount, ownerShare: share });
    }
    return { id: company.id, name: company.name, percentage, companyProfit, companyExpenses, finalPnl: companyProfit - companyExpenses, ownerProfit };
  });
  const assignedIds = new Set([...owner.companyLinks.map((link) => link.companyId), ...shareholders.filter((row) => row.status === "ACTIVE" && !row.deletedAt).map((row) => row.companyId)]);
  const free = accessible.filter((company) => !assignedIds.has(company.id));
  const allPayments = owner.entries;
  const payments = allPayments.filter((entry) => !entry.deletedAt);
  const deletedPayments = allPayments.filter((entry) => entry.deletedAt);
  const transferGroupIds = [...new Set(allPayments.map((entry) => entry.groupId).filter((id): id is string => Boolean(id)))];
  const counterparts = transferGroupIds.length ? await db.ownerEntry.findMany({ where: { groupId: { in: transferGroupIds }, ownerId: { not: owner.id } }, include: { owner: { select: { id: true, name: true } } } }) : [];
  const counterpartOf = (groupId: string | null, live: boolean) => {
    if (!groupId) return undefined;
    const matches = counterparts.filter((row) => row.groupId === groupId);
    return (live ? matches.find((row) => !row.deletedAt) : matches.find((row) => row.deletedAt)) ?? matches[0];
  };
  const totalProfit = companies.reduce((sum, row) => sum + row.ownerProfit, 0);
  const paymentRows = payments.map((entry) => {
    const amount = Number(entry.amount.toString());
    const direction = entry.direction;
    const counterpart = counterpartOf(entry.groupId, true);
    const isTransfer = direction === "TRANSFER_OUT" || direction === "TRANSFER_IN";
    const transfer = isTransfer ? partnerTransferView(direction, counterpart?.owner.name ?? "-") : null;
    return {
      id: entry.id,
      kind: "payment" as const,
      date: entry.entryDate,
      createdAt: entry.createdAt,
      companyName: transfer ? transfer.counterpartyLabel : "-",
      companyId: "",
      groupId: entry.groupId,
      fromOwnerId: direction === "TRANSFER_IN" ? counterpart?.owner.id ?? "" : owner.id,
      toOwnerId: direction === "TRANSFER_OUT" ? counterpart?.owner.id ?? "" : owner.id,
      isTransfer,
      idValue: transfer ? transfer.tag : direction === "RECEIVED" ? "RECEIVED" : "PAID",
      remarks: entry.remarks || (isTransfer ? "INTERNAL TRANSFER" : direction === "PAID" ? "PAID TO PARTNER" : "RECEIVED FROM PARTNER"),
      amount,
      ownerShare: partnerEntryShare(direction, amount),
      direction,
    };
  });
  const settlementLedger = settlementRows.map((row) => ({ ...row, kind: "share" as const, companyId: "", direction: undefined as "PAID" | "RECEIVED" | undefined }));
  const ledger = partnerRunningBalances([...settlementLedger, ...paymentRows].sort((x, y) => x.date.getTime() - y.date.getTime() || x.createdAt.getTime() - y.createdAt.getTime())).reverse();
  const deletedRows = deletedPayments.map((entry) => {
    const amount = Number(entry.amount.toString());
    const direction = entry.direction;
    const counterpart = counterpartOf(entry.groupId, false);
    const isTransfer = direction === "TRANSFER_OUT" || direction === "TRANSFER_IN";
    const transfer = isTransfer ? partnerTransferView(direction, counterpart?.owner.name ?? "-") : null;
    return { id: entry.id, kind: "payment" as const, date: entry.entryDate, createdAt: entry.createdAt, companyName: transfer ? transfer.counterpartyLabel : "-", companyId: "", groupId: entry.groupId, fromOwnerId: direction === "TRANSFER_IN" ? counterpart?.owner.id ?? "" : owner.id, toOwnerId: direction === "TRANSFER_OUT" ? counterpart?.owner.id ?? "" : owner.id, isTransfer, idValue: transfer ? transfer.tag : direction, remarks: entry.remarks || "", amount, ownerShare: partnerEntryShare(direction, amount), direction, balance: 0 };
  }).sort((x, y) => y.date.getTime() - x.date.getTime() || y.createdAt.getTime() - x.createdAt.getTime());
  const paid = payments.filter((entry) => entry.direction === "PAID").reduce((sum, entry) => sum + Number(entry.amount.toString()), 0);
  const received = payments.filter((entry) => entry.direction === "RECEIVED").reduce((sum, entry) => sum + Number(entry.amount.toString()), 0);
  const balance = partnerBalanceDue(totalProfit, payments.map((entry) => ({ direction: entry.direction, amount: Number(entry.amount.toString()) })));
  return { owner, accessible, accessibleIds, companyIds, companies, free, payments, ledger, deletedRows, totalProfit, paid, received, balance };
}

export type PartnerLedger = NonNullable<Awaited<ReturnType<typeof loadPartnerLedger>>>;
export type PartnerLedgerRow = PartnerLedger["ledger"][number];
