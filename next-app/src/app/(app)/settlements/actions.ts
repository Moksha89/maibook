"use server";

import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import type { ActionState } from "@/lib/actions/types";
import { requireCompanyCapability, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { postSettlement, postSettlements, reverseSettlement, SettlementRowError } from "@/lib/services/settlements";
import { settlementRemark } from "@/lib/services/settlement-remarks";
import { parseSettlementRows, settlementSchema } from "@/lib/validation/settlement";

export async function createSettlementAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("settlements.create");
  const parsed = settlementSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyCapability(parsed.data.companyId, "settlements_create");
  const session = await requireSession();
  try {
    const posted = await postSettlement({ ...parsed.data, actorId: session.userId, requestId: randomUUID() });
    const subAgent = (await db.agentIdentifier.findUnique({ where: { id: posted.identifierId }, select: { type: true } }))?.type === "SUB_AGENT";
    const share = (subAgent ? 1 : -1) * Number(posted.agentShare.toString()) * (Number(posted.amount.toString()) < 0 ? -1 : 1);
    const who = Math.abs(share) < 0.5 ? "Settled" : share > 0 ? "Agent owes company" : "Company owes agent";
    revalidatePath("/settlements");
    revalidatePath("/identifiers");
    revalidatePath("/agents");
    revalidatePath("/ledger");
    return { status: "success", message: `Settlement posted. ${who}${Math.abs(share) < 0.5 ? "" : ` ${Math.abs(share).toLocaleString("en-IN", { maximumFractionDigits: 0, signDisplay: "negative" })}`}.`, data: { idempotencyKey: randomUUID() } };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "success", message: "This settlement was already posted.", data: { idempotencyKey: randomUUID() } };
    return { status: "error", message: error instanceof Error ? error.message : "The settlement could not be posted." };
  }
}

export async function createBulkSettlementAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("settlements.create");
  let raw: unknown;
  try {
    raw = JSON.parse(String(formData.get("rows") ?? "[]"));
  } catch {
    return { status: "error", message: "The settlements could not be posted." };
  }
  const parsed = parseSettlementRows(raw);
  if (!parsed.ok) return { status: "error", message: parsed.message, fieldErrors: parsed.fieldErrors };
  const session = await requireSession();
  const companyIds = [...new Set(parsed.data.map((row) => row.companyId))];
  for (const companyId of companyIds) await requireCompanyCapability(companyId, "settlements_create");
  try {
    const posted = await postSettlements(parsed.data.map((row) => ({ ...row, actorId: session.userId, requestId: randomUUID() })));
    const total = parsed.data.reduce((sum, row) => sum + Number(row.amount), 0);
    const totalLabel = total.toLocaleString("en-IN", { maximumFractionDigits: 2, signDisplay: "negative" });
    revalidatePath("/settlements");
    revalidatePath("/identifiers");
    revalidatePath("/agents");
    revalidatePath("/ledger");
    return { status: "success", message: `Posted ${posted.length} settlement${posted.length === 1 ? "" : "s"} totalling ${totalLabel}.` };
  } catch (error) {
    if (error instanceof SettlementRowError) {
      return { status: "error", message: error.message, fieldErrors: { [error.identifierId]: [error.message] } };
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return { status: "error", message: "One of these settlements was already posted. Nothing was saved." };
    }
    return { status: "error", message: error instanceof Error ? error.message : "The settlements could not be posted." };
  }
}

export async function reverseSettlementAction(formData: FormData) {
  await requirePermission("settlements.reverse");
  const settlementId = String(formData.get("settlementId") || "");
  const reason = String(formData.get("reason") || "Reversed by an authorized user").slice(0, 500);
  if (!z.string().uuid().safeParse(settlementId).success) notFound();
  const settlement = await db.settlement.findUnique({ where: { id: settlementId }, select: { companyId: true } });
  if (!settlement) notFound();
  await requireCompanyCapability(settlement.companyId, "settlements_delete");
  const session = await requireSession();
  await reverseSettlement(settlementId, session.userId, randomUUID(), reason);
  revalidatePath("/settlements"); revalidatePath("/identifiers"); revalidatePath("/agents"); revalidatePath("/ledger");
}

/** Set or clear a posted settlement's custom remark. A custom remark replaces "Settlement <ID>"; clearing it restores that default. */
export async function updateSettlementRemarkAction(formData: FormData): Promise<ActionState> {
  await requirePermission("settlements.create");
  const settlementId = String(formData.get("settlementId") || "");
  if (!z.string().uuid().safeParse(settlementId).success) return { status: "error", message: "This settlement no longer exists." };
  const parsed = z.string().trim().max(500).safeParse(String(formData.get("remarks") ?? ""));
  if (!parsed.success) return { status: "error", message: "Remarks can be at most 500 characters." };
  const custom = parsed.data.toUpperCase() || null;
  const settlement = await db.settlement.findUnique({ where: { id: settlementId }, select: { id: true, companyId: true, remarks: true, identifier: { select: { value: true } } } });
  if (!settlement) return { status: "error", message: "This settlement no longer exists." };
  await requireCompanyCapability(settlement.companyId, "settlements_edit");
  const session = await requireSession();
  const remark = settlementRemark(custom, settlement.identifier.value);
  await db.$transaction([
    db.settlement.update({ where: { id: settlement.id }, data: { remarks: custom } }),
    db.ledgerEntry.updateMany({ where: { sourceEntity: "Settlement", sourceId: settlement.id }, data: { remarks: remark } }),
    db.uplineEntry.updateMany({ where: { settlementId: settlement.id }, data: { remarks: remark } }),
    db.auditLog.create({ data: { actorId: session.userId, companyId: settlement.companyId, action: "settlement.remark", entityType: "Settlement", entityId: settlement.id, requestId: randomUUID(), oldValues: { remarks: settlement.remarks }, newValues: { remarks: custom } } }),
  ]);
  revalidatePath("/settlements"); revalidatePath("/identifiers"); revalidatePath("/agents"); revalidatePath("/ledger"); revalidatePath("/companies"); revalidatePath("/sites");
  return { status: "success", message: custom ? "Remark saved." : "Remark cleared." };
}
