import "server-only";

import { Prisma } from "@prisma/client";

import { financialTransaction } from "@/lib/services/financial-transaction";
import { calculateSettlement, decimal, effectiveAgentPercentage, payableShare, splitCreditDebit } from "@/lib/domain/finance";
import { commissionRemark, settlementRemark } from "@/lib/services/settlement-remarks";
import { recalculateAgentBalances, recalculateNonAgentBalances } from "@/lib/services/ledger";
import { identifierShareAt } from "@/lib/services/identifier-share-history";
import { agentRateTotal, agentSettlementPostings, agentsAt, settlementCommissions, settlementPrimaryAgentId } from "@/lib/services/identifier-agent-assignment";

export interface PostSettlementInput {
  companyId: string;
  identifierId: string;
  uplineId?: string;
  amount: string | number;
  settlementDate: Date;
  remarks?: string;
  idempotencyKey: string;
  actorId: string;
  requestId: string;
}

function pd(value: { toString(): string }) {
  return new Prisma.Decimal(value.toString());
}

export class SettlementRowError extends Error {
  identifierId: string;
  constructor(identifierId: string, message: string) {
    super(message);
    this.name = "SettlementRowError";
    this.identifierId = identifierId;
  }
}

export async function postSettlementInTx(tx: Prisma.TransactionClient, input: PostSettlementInput) {
  const amount = decimal(input.amount).toDecimalPlaces(8);
  if (amount.isZero()) throw new Error("Settlement amount cannot be zero.");

      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${input.companyId}))`;
      const existing = await tx.settlement.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
      if (existing) {
        if (existing.companyId !== input.companyId) throw new Error("This idempotency key is already in use.");
        // A retry of the same submission returns the original result; a different payload must not be silently ignored.
        const sameDay = existing.settlementDate.toISOString().slice(0, 10) === input.settlementDate.toISOString().slice(0, 10);
        if (existing.identifierId !== input.identifierId || !existing.amount.eq(amount.toString()) || !sameDay) throw new Error("This submission was already posted with different details. Reload the form and submit again as a new settlement.");
        return existing;
      }
      await tx.$queryRaw`SELECT "id" FROM "agent_ids" WHERE "id" = ${input.identifierId}::uuid FOR UPDATE`;
      const identifier = await tx.agentIdentifier.findFirst({ where: { id: input.identifierId, companyId: input.companyId, deletedAt: null, status: "ACTIVE" }, include: { site: { select: { uplinePercentage: true } } } });
      if (!identifier) throw new Error("The selected ID is unavailable.");
      const splits = agentsAt(await tx.identifierAgentAssignment.findMany({ where: { identifierId: identifier.id } }), new Date());
      if (!splits.length) throw new Error("Link an agent to this ID before posting a settlement.");
      // SubAgent IDs: the first row is the primary sub-agent; normal IDs keep the largest-% agent.
      const primaryId = settlementPrimaryAgentId(identifier.type, splits)!;
      for (const row of splits) {
        await tx.$queryRaw`SELECT "agent_id" FROM "company_agents" WHERE "company_id" = ${input.companyId}::uuid AND "agent_id" = ${row.agentId}::uuid FOR UPDATE`;
      }
      const memberships = await tx.companyAgent.findMany({ where: { companyId: input.companyId, agentId: { in: splits.map((row) => row.agentId) } } });
      if (memberships.length !== splits.length || memberships.some((row) => row.removedAt)) throw new Error("Every assigned agent must belong to this company.");
      const membershipByAgent = new Map(memberships.map((row) => [row.agentId, row]));

      const upline = input.uplineId ? await tx.upline.findFirst({ where: { id: input.uplineId, companyId: input.companyId, status: "ACTIVE", deletedAt: null } }) : null;
      if (input.uplineId && !upline) throw new Error("The selected upline is unavailable.");
      if (upline) await tx.$queryRaw`SELECT "id" FROM "uplines" WHERE "id" = ${upline.id}::uuid FOR UPDATE`;
      // SubAgent IDs keep their percentage with the sub agent; the agent is posted the remainder.
      // With secondaries: primary P% and secondaries ΣS% all come from the total, so our share = 100 − P − ΣS (= 100 − total).
      // Use the ID % in force at post time so a later % edit cannot change this settlement.
      const shareHistory = await tx.identifierShareHistory.findMany({ where: { identifierId: identifier.id }, orderBy: { effectiveFrom: "asc" } });
      const configuredPercentage = splits.length ? agentRateTotal(splits) : identifierShareAt(shareHistory, new Date(), Number(identifier.percentageRate.toString()));
      const appliedAgentPercentage = effectiveAgentPercentage(identifier.type, String(configuredPercentage));
      // The upline share comes from the ID's site upline %; an ID without a site falls back to the chosen upline's %.
      const uplinePercentage = identifier.site ? decimal(identifier.site.uplinePercentage.toString()) : decimal(upline?.percentageRate.toString() ?? 0);
      const calculation = calculateSettlement(amount, appliedAgentPercentage, uplinePercentage, identifier.type);
      const direction = amount.isNegative() ? -1 : 1;
      // Payable convention (same as the agent ledger): a profit settlement stores a negative upline amount — the company owes them.
      const signedUplineShare = payableShare(amount, calculation.uplineShare);
      const signedCompanyProfit = calculation.companyProfit.mul(direction);
      // Each agent line keeps the full settlement coins. Normal IDs use that agent's own rate; sub-agent IDs post the
      // primary's remainder (100 − P)% to the primary and pay each secondary its own S% out of our share.
      const postings = agentSettlementPostings(amount, identifier.type, splits);
      const cashByAgent = new Map(postings.map((row) => [row.agentId, row.cash] as const));
      const postingByAgent = new Map(postings.map((row) => [row.agentId, row] as const));
      // Agent commission (CM): positive settlements only, for every agent with CM on; payable to the agent, taken out of company profit.
      const commissions = settlementCommissions(amount, splits, postings, identifier.type);
      const commissionTotal = commissions.reduce((sum, row) => sum.add(row.amount), decimal(0));
      const companyAggregation = await tx.ledgerEntryLine.aggregate({ where: { companyId: input.companyId, accountType: "COMPANY", entry: { deletedAt: null } }, _sum: { cashValue: true } });
      const companyOpening = decimal(companyAggregation._sum.cashValue?.toString() ?? 0);
      const companyClosing = companyOpening.add(signedCompanyProfit);
      const uplineOpening = decimal(upline?.currentBalance.toString() ?? 0);
      const uplineClosing = uplineOpening.add(signedUplineShare);
      const uplineAmounts = splitCreditDebit(signedUplineShare);
      const companyAmounts = splitCreditDebit(signedCompanyProfit);

      const settlement = await tx.settlement.create({
        data: {
          companyId: input.companyId,
          agentId: primaryId,
          identifierId: identifier.id,
          settlementDate: input.settlementDate,
          amount: pd(amount),
          absoluteAmount: pd(calculation.absoluteAmount),
          agentPercentage: pd(appliedAgentPercentage),
          agentShare: pd(calculation.agentShare),
          // Stored company profit is net of commission (losses grow by it), so reports and distribution use the net figure.
          companyShare: pd(calculation.companyShare.sub(commissionTotal.mul(direction))),
          commission: pd(commissionTotal),
          uplinePercentage: pd(uplinePercentage),
          uplineShare: pd(calculation.uplineShare),
          remarks: input.remarks || null,
          idempotencyKey: input.idempotencyKey,
          createdById: input.actorId,
        },
      });
      const lines: Prisma.LedgerEntryLineCreateWithoutEntryInput[] = [];
      for (const row of splits) {
        const posting = postingByAgent.get(row.agentId)!;
        const cash = posting.cash;
        // A 0% share posts no agent settlement line (commission, if any, is a separate entry).
        if (cash.isZero()) continue;
        const opening = decimal(membershipByAgent.get(row.agentId)!.currentBalance.toString());
        const closing = opening.add(cash);
        const amounts = splitCreditDebit(cash);
        lines.push({ company: { connect: { id: input.companyId } }, accountType: "AGENT" as const, agent: { connect: { id: row.agentId } }, coins: pd(posting.coins), rate: pd(posting.rate), cashValue: pd(cash), credit: pd(amounts.credit), debit: pd(amounts.debit), openingBalance: pd(opening), closingBalance: pd(closing), sequence: lines.length + 1 });
      }
      if (upline) lines.push({ company: { connect: { id: input.companyId } }, accountType: "UPLINE", upline: { connect: { id: upline.id } }, coins: pd(signedUplineShare), rate: 1, cashValue: pd(signedUplineShare), credit: pd(uplineAmounts.credit), debit: pd(uplineAmounts.debit), openingBalance: pd(uplineOpening), closingBalance: pd(uplineClosing), sequence: lines.length + 1 });
      lines.push({ company: { connect: { id: input.companyId } }, accountType: "COMPANY", coins: pd(signedCompanyProfit), rate: 1, cashValue: pd(signedCompanyProfit), credit: pd(companyAmounts.credit), debit: pd(companyAmounts.debit), openingBalance: pd(companyOpening), closingBalance: pd(companyClosing), sequence: lines.length + 1 });
      await tx.ledgerEntry.create({
        data: {
          companyId: input.companyId,
          entryType: "SETTLEMENT",
          entryDate: input.settlementDate,
          remarks: settlementRemark(input.remarks, identifier.value),
          sourceEntity: "Settlement",
          sourceId: settlement.id,
          idempotencyKey: `settlement:${input.idempotencyKey}`,
          createdById: input.actorId,
          lines: {
            create: lines,
          },
        },
      });
      if (commissions.length) {
        // A separate entry linked to the settlement (reversing the settlement deletes it): each agent's commission payable
        // (negative = company owes the agent) and the matching reduction of company profit.
        const commissionLines: Prisma.LedgerEntryLineCreateWithoutEntryInput[] = commissions.map((row, index) => {
          const cash = row.amount.neg();
          const amounts = splitCreditDebit(cash);
          return { company: { connect: { id: input.companyId } }, accountType: "AGENT" as const, agent: { connect: { id: row.agentId } }, coins: pd(row.base.neg()), rate: pd(decimal(row.percentage).div(100).toDecimalPlaces(8)), cashValue: pd(cash), credit: pd(amounts.credit), debit: pd(amounts.debit), openingBalance: 0, closingBalance: 0, sequence: index + 1 };
        });
        const companyCut = commissionTotal.neg();
        const cutAmounts = splitCreditDebit(companyCut);
        commissionLines.push({ company: { connect: { id: input.companyId } }, accountType: "COMPANY", coins: pd(companyCut), rate: 1, cashValue: pd(companyCut), credit: pd(cutAmounts.credit), debit: pd(cutAmounts.debit), openingBalance: 0, closingBalance: 0, sequence: commissionLines.length + 1 });
        await tx.ledgerEntry.create({ data: { companyId: input.companyId, entryType: "SETTLEMENT", entryDate: input.settlementDate, remarks: commissionRemark(identifier.value), sourceEntity: "SettlementCommission", sourceId: settlement.id, idempotencyKey: `settlement-commission:${input.idempotencyKey}`, createdById: input.actorId, lines: { create: commissionLines } } });
      }
      if (upline) {
        await tx.uplineEntry.create({ data: { companyId: input.companyId, uplineId: upline.id, settlementId: settlement.id, source: "SETTLEMENT", entryDate: input.settlementDate, amount: pd(signedUplineShare), remarks: settlementRemark(input.remarks, identifier.value), createdById: input.actorId } });
        await tx.upline.update({ where: { id: upline.id }, data: { currentBalance: pd(uplineClosing) } });
      }
      await Promise.all([
        tx.agentIdentifier.update({ where: { id: identifier.id }, data: { currentBalance: { increment: pd(amount) } } }),
        ...splits.map((row) => {
          const cash = cashByAgent.get(row.agentId)!;
          const opening = decimal(membershipByAgent.get(row.agentId)!.currentBalance.toString());
          return tx.companyAgent.update({ where: { companyId_agentId: { companyId: input.companyId, agentId: row.agentId } }, data: { currentBalance: pd(opening.add(cash)) } });
        }),
        tx.auditLog.create({ data: { actorId: input.actorId, companyId: input.companyId, action: "settlement.create", entityType: "Settlement", entityId: settlement.id, requestId: input.requestId, newValues: { identifierId: identifier.id, uplineId: upline?.id, amount: amount.toString(), agentPercentage: appliedAgentPercentage.toString(), configuredPercentage: identifier.percentageRate.toString(), identifierType: identifier.type, agentShare: calculation.agentShare.toString(), uplineShare: calculation.uplineShare.toString(), companyShare: calculation.companyShare.toString(), companyProfit: calculation.companyProfit.toString(), agents: splits, commissions: commissions.map((row) => ({ agentId: row.agentId, mode: row.mode, percentage: row.percentage, amount: row.amount.toString() })) } } }),
      ]);
      for (const row of splits) await recalculateAgentBalances(tx, input.companyId, row.agentId);
      await recalculateNonAgentBalances(tx, input.companyId);
      return settlement;
}

export async function postSettlement(input: PostSettlementInput) {
  return financialTransaction((tx) => postSettlementInTx(tx, input));
}

export async function postSettlements(inputs: PostSettlementInput[]) {
  if (!inputs.length) throw new Error("Enter at least one amount.");
  return financialTransaction(async (tx) => {
    const companyIds = [...new Set(inputs.map((row) => row.companyId))].sort();
    for (const companyId of companyIds) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${companyId}))`;
    }
    const posted = [];
    for (const input of inputs) {
      try {
        posted.push(await postSettlementInTx(tx, input));
      } catch (error) {
        const message = error instanceof Error ? error.message : "The settlement could not be posted.";
        throw new SettlementRowError(input.identifierId, message);
      }
    }
    return posted;
  });
}

export async function reverseSettlement(settlementId: string, actorId: string, requestId: string, reason: string) {
  return financialTransaction(async (tx) => {
    const settlement = await tx.settlement.findUniqueOrThrow({ where: { id: settlementId }, include: { uplineEntries: { where: { deletedAt: null } } } });
    if (settlement.status === "REVERSED") return { duplicate: true };
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${settlement.companyId}))`;
    await tx.$queryRaw`SELECT "id" FROM "settlements" WHERE "id" = ${settlement.id}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT "id" FROM "agent_ids" WHERE "id" = ${settlement.identifierId}::uuid FOR UPDATE`;
    const settlementEntry = await tx.ledgerEntry.findFirst({ where: { sourceEntity: "Settlement", sourceId: settlement.id, deletedAt: null }, include: { lines: true } });
    if (!settlementEntry) throw new Error("The settlement ledger entry is missing.");
    const commissionEntries = await tx.ledgerEntry.findMany({ where: { sourceEntity: "SettlementCommission", sourceId: settlement.id, deletedAt: null }, include: { lines: true } });
    const agentIds = [...new Set([settlement.agentId, ...commissionEntries.flatMap((entry) => entry.lines.flatMap((line) => line.accountType === "AGENT" && line.agentId ? [line.agentId] : [])), ...settlementEntry.lines.filter((line) => line.accountType === "AGENT" && line.agentId).map((line) => line.agentId!)])];
    for (const agentId of agentIds) {
      await tx.$queryRaw`SELECT "agent_id" FROM "company_agents" WHERE "company_id" = ${settlement.companyId}::uuid AND "agent_id" = ${agentId}::uuid FOR UPDATE`;
    }
    const distributions = await tx.shareholderEntry.findMany({ where: { companyId: settlement.companyId, source: "SETTLEMENT_PROFIT", deletedAt: null, periodStart: { lte: settlement.settlementDate }, periodEnd: { gte: settlement.settlementDate } } });
    const distributionPeriods = new Map(distributions.filter((entry) => entry.periodStart && entry.periodEnd).map((entry) => [`${entry.periodStart!.toISOString()}:${entry.periodEnd!.toISOString()}`, { start: entry.periodStart!, end: entry.periodEnd! }]));
    for (const entry of distributions) await tx.shareholder.update({ where: { id: entry.shareholderId }, data: { currentBalance: { decrement: entry.amount } } });
    if (distributions.length) await tx.shareholderEntry.updateMany({ where: { id: { in: distributions.map((entry) => entry.id) } }, data: { deletedAt: new Date() } });
    for (const period of distributionPeriods.values()) await tx.settlement.updateMany({ where: { companyId: settlement.companyId, settlementDate: { gte: period.start, lte: period.end } }, data: { profitDistributedAt: null } });
    for (const entry of settlement.uplineEntries) { await tx.$queryRaw`SELECT "id" FROM "uplines" WHERE "id" = ${entry.uplineId}::uuid FOR UPDATE`; await tx.upline.update({ where: { id: entry.uplineId }, data: { currentBalance: { decrement: entry.amount } } }); }
    await Promise.all([
      tx.uplineEntry.updateMany({ where: { settlementId: settlement.id, deletedAt: null }, data: { deletedAt: new Date() } }),
      tx.ledgerEntry.update({ where: { id: settlementEntry.id }, data: { deletedAt: new Date() } }),
      tx.ledgerEntry.updateMany({ where: { id: { in: commissionEntries.map((entry) => entry.id) } }, data: { deletedAt: new Date() } }),
      tx.agentIdentifier.update({ where: { id: settlement.identifierId }, data: { currentBalance: { decrement: settlement.amount } } }),
      tx.settlement.update({ where: { id: settlement.id }, data: { status: "REVERSED", reversedAt: new Date() } }),
    ]);
    for (const agentId of agentIds) await recalculateAgentBalances(tx, settlement.companyId, agentId);
    await recalculateNonAgentBalances(tx, settlement.companyId);
    await tx.auditLog.create({ data: { actorId, companyId: settlement.companyId, action: "settlement.reverse", entityType: "Settlement", entityId: settlement.id, requestId, oldValues: { status: settlement.status }, newValues: { status: "REVERSED", reason, reversedShareholderDistributions: distributions.length } } });
    return { duplicate: false };
  });
}
