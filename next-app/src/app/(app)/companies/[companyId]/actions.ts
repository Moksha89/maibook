"use server";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import type { ActionState } from "@/lib/actions/types";
import { createRightIsScoped, hasPermission, requireAnyPermission, requireCompanyAccess, requireGroupAccess, requireGroupVisible, requirePermission } from "@/lib/auth/permissions";
import { assertGroupWrite, assignmentsApply, grantCreatorGroupAccess } from "@/lib/auth/site-group-access";
import { isUuid } from "@/lib/validation/common";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { decimal, splitCreditDebit } from "@/lib/domain/finance";
import { normalizeEmail, normalizeName, normalizePhone } from "@/lib/domain/normalization";
import { distributeCompanyProfit } from "@/lib/services/profit-distribution";
import { financialTransaction } from "@/lib/services/financial-transaction";
import { recalculateNonAgentBalances } from "@/lib/services/ledger";
import { linkOwnerFromShareholder, unlinkOwnerFromShareholder } from "@/lib/services/owner-shareholder-link";
import { manualUplineEntrySchema, profitDistributionSchema, shareholderSchema, uplineGroupSchema, uplineSchema } from "@/lib/validation/company-workspace";
import { whole } from "@/lib/format";

export async function createUplineAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("uplines.create");
  const parsed = uplineSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyAccess(parsed.data.companyId, "FULL");
  try {
    const created = await db.upline.create({ data: { ...parsed.data, normalizedName: normalizeName(parsed.data.name) } });
    await auditCompany(parsed.data.companyId, "upline.create", "Upline", created.id, { newValues: { name: parsed.data.name, percentageRate: parsed.data.percentageRate } });
    revalidatePath("/", "layout");
    revalidatePath(`/companies/${parsed.data.companyId}`);
    return { status: "success", message: `${parsed.data.name} was added.` };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "An upline with this name already exists." };
    throw error;
  }
}

export async function createUplineGroupAction(_: ActionState, formData: FormData): Promise<ActionState> {
  // "Can create upline groups": its own permission (SuperAdmin / Admin / Manager through the role, anyone else through the personal toggle).
  await requirePermission("upline_groups.create");
  if (!(await hasPermission("upline_groups.read")) && (await assignmentsApply())) { const { forbidden } = await import("next/navigation"); forbidden(); }
  const scoped = (await createRightIsScoped("upline_groups.create")) || (await assignmentsApply());
  const parsed = uplineGroupSchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message };
  // A user who holds it ONLY through the toggle must link the group to a company they have FULL access on. Role holders may still create company-less groups.
  const companyId = String(formData.get("companyId") || "") || null;
  if (scoped && !companyId) return { status: "error", message: "Pick one of your companies for the new group." };
  if (companyId) {
    if (!isUuid(companyId)) return { status: "error", message: "This company is unavailable." };
    await requireCompanyAccess(companyId, "FULL");
    const company = await db.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { id: true } });
    if (!company) return { status: "error", message: "This company is unavailable." };
  }
  try {
    const group = await db.uplineGroup.create({ data: { name: parsed.data.name, normalizedName: normalizeName(parsed.data.name), companyId } });
    const session = await requireSession();
    await grantCreatorGroupAccess(session.userId, group.id);
    await auditCompany(companyId, "upline_group.create", "UplineGroup", group.id, { newValues: { name: parsed.data.name, companyId } });
    revalidatePath("/upline-groups");
    return { status: "success", message: "Upline group created." };
  } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "An upline group with this name already exists." }; throw error; }
}

export async function updateUplineGroupAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requireAnyPermission("uplines.update", "upline_groups.update");
  const groupId = String(formData.get("groupId") || "");
  const group = await db.uplineGroup.findUnique({ where: { id: groupId } });
  if (!group) return { status: "error", message: "This upline group no longer exists." };
  await requireGroupAccess(group.companyId, "FULL");
  await requireGroupVisible(group.id);
  await assertGroupWrite(group.id);
  const parsed = uplineGroupSchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message };
  try {
    await db.uplineGroup.update({ where: { id: groupId }, data: { name: parsed.data.name, normalizedName: normalizeName(parsed.data.name) } });
  } catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "An upline group with this name already exists." }; throw error; }
  await auditCompany(group.companyId, "upline_group.update", "UplineGroup", group.id, { oldValues: { name: group.name }, newValues: { name: parsed.data.name } });
  if (group.companyId) revalidatePath(`/companies/${group.companyId}`);
  revalidatePath("/upline-groups"); revalidatePath(`/upline-groups/${groupId}`);
  return { status: "success", message: "Upline group updated." };
}

export async function deleteUplineGroupAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("uplines.delete");
  const groupId = String(formData.get("groupId") || "");
  const group = await db.uplineGroup.findUnique({ where: { id: groupId }, include: { members: true } });
  if (!group) return { status: "error", message: "This upline group no longer exists." };
  await requireGroupAccess(group.companyId, "FULL");
  await requireGroupVisible(group.id);
  await db.uplineGroup.delete({ where: { id: groupId } });
  await auditCompany(group.companyId, "upline_group.delete", "UplineGroup", group.id, { oldValues: { name: group.name, members: group.members.map((m) => ({ uplineId: m.uplineId, percentage: m.percentageRate.toString() })) } });
  if (group.companyId) revalidatePath(`/companies/${group.companyId}`);
  revalidatePath("/upline-groups");
  return { status: "success", message: `${group.name} was deleted.` };
}

export async function createManualUplineEntryAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("uplines.distribute");
  const parsed = manualUplineEntrySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyAccess(parsed.data.companyId, "FULL");
  const session = await requireSession();
  await financialTransaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${parsed.data.companyId}))`;
    await tx.$queryRaw`SELECT "id" FROM "uplines" WHERE "id" = ${parsed.data.uplineId}::uuid FOR UPDATE`;
    const upline = await tx.upline.findFirstOrThrow({ where: { id: parsed.data.uplineId, companyId: parsed.data.companyId, deletedAt: null } });
    const amount = decimal(parsed.data.amount).toDecimalPlaces(8);
    if (amount.isZero()) throw new Error("Amount must be at least 0.00000001 in magnitude.");
    const opening = decimal(upline.currentBalance.toString());
    const closing = opening.add(amount);
    const amounts = splitCreditDebit(amount);
    await tx.uplineEntry.create({ data: { companyId: parsed.data.companyId, uplineId: upline.id, source: "MANUAL", entryDate: parsed.data.entryDate, amount: new Prisma.Decimal(amount.toString()), remarks: parsed.data.remarks || null, createdById: session.userId } });
    await tx.ledgerEntry.create({ data: { companyId: parsed.data.companyId, entryType: "MANUAL_UPLINE", entryDate: parsed.data.entryDate, remarks: parsed.data.remarks || `Manual upline entry for ${upline.name}`, createdById: session.userId, lines: { create: { companyId: parsed.data.companyId, accountType: "UPLINE", uplineId: upline.id, coins: new Prisma.Decimal(amount.toString()), rate: 1, cashValue: new Prisma.Decimal(amount.toString()), credit: new Prisma.Decimal(amounts.credit.toString()), debit: new Prisma.Decimal(amounts.debit.toString()), openingBalance: new Prisma.Decimal(opening.toString()), closingBalance: new Prisma.Decimal(closing.toString()), sequence: 1 } } } });
    await tx.upline.update({ where: { id: upline.id }, data: { currentBalance: new Prisma.Decimal(closing.toString()) } });
    await recalculateNonAgentBalances(tx, parsed.data.companyId);
    await tx.auditLog.create({ data: { actorId: session.userId, companyId: parsed.data.companyId, action: "upline.manual_entry.create", entityType: "Upline", entityId: upline.id, requestId: randomUUID(), newValues: { amount: amount.toString(), excludedFromShareholderProfit: true } } });
  });
  revalidatePath(`/companies/${parsed.data.companyId}`);
  return { status: "success", message: "Manual upline entry posted. It is excluded from shareholder profit." };
}

export async function createShareholderAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.create");
  const parsed = shareholderSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyAccess(parsed.data.companyId, "FULL");
  const session = await requireSession();
  try {
    await db.$transaction(async (tx) => {
      const created = await tx.shareholder.create({ data: { companyId: parsed.data.companyId, name: parsed.data.name, normalizedName: normalizeName(parsed.data.name), percentage: parsed.data.percentage, phone: parsed.data.phone ? normalizePhone(parsed.data.phone) : null, email: parsed.data.email ? normalizeEmail(parsed.data.email) : null } });
      await linkOwnerFromShareholder(tx, created, session.userId);
    });
    revalidatePath(`/companies/${parsed.data.companyId}`);
    revalidatePath("/owners");
    return { status: "success", message: `${parsed.data.name} was added.` };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "A shareholder with this name already exists." };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2004") return { status: "error", message: "Active shareholder percentages cannot exceed 100 percent." };
    if (error instanceof Error && error.message.includes("cannot exceed 100")) return { status: "error", message: "Active shareholder percentages cannot exceed 100 percent." };
    throw error;
  }
}

const assignShareholderSchema = shareholderSchema.pick({ companyId: true, name: true, percentage: true });

/** Assign a shareholder (usually one already used in another of the user's companies) to this company, copying their contact details. */
export async function assignShareholderAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.create");
  const parsed = assignShareholderSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyAccess(parsed.data.companyId, "FULL");
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const source = await db.shareholder.findFirst({
    where: { normalizedName: normalizeName(parsed.data.name), deletedAt: null, companyId: { not: parsed.data.companyId }, company: { deletedAt: null, ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }) } },
    orderBy: { createdAt: "desc" },
    select: { phone: true, email: true },
  });
  try {
    await db.$transaction(async (tx) => {
      const created = await tx.shareholder.create({ data: { companyId: parsed.data.companyId, name: parsed.data.name, normalizedName: normalizeName(parsed.data.name), percentage: parsed.data.percentage, phone: source?.phone ?? null, email: source?.email ?? null } });
      await linkOwnerFromShareholder(tx, created, session.userId);
    });
    revalidatePath(`/companies/${parsed.data.companyId}`);
    revalidatePath("/owners");
    return { status: "success", message: `${parsed.data.name} was assigned.` };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "This shareholder is already assigned to the company." };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2004") return { status: "error", message: "Active shareholder percentages cannot exceed 100 percent." };
    if (error instanceof Error && error.message.includes("cannot exceed 100")) return { status: "error", message: "Active shareholder percentages cannot exceed 100 percent." };
    throw error;
  }
}

export async function distributeProfitAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.distribute");
  const parsed = profitDistributionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyAccess(parsed.data.companyId, "FULL");
  const session = await requireSession();
  try {
    const result = await distributeCompanyProfit({ ...parsed.data, actorId: session.userId, requestId: randomUUID() });
    revalidatePath(`/companies/${parsed.data.companyId}`);
    return { status: "success", message: result.duplicate ? "This profit period was already distributed." : `${whole(result.companyProfit)} distributed across ${result.allocationCount} shareholders.`, data: { idempotencyKey: randomUUID() } };
  } catch (error) {
    return { status: "error", message: error instanceof Error ? error.message : "Profit could not be distributed." };
  }
}

function overHundred(error: unknown) {
  return (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2004") || (error instanceof Error && error.message.includes("cannot exceed 100"));
}

const updateUplineSchema = uplineSchema.omit({ companyId: true }).extend({ uplineId: z.string().uuid() });
const updateShareholderSchema = shareholderSchema.omit({ companyId: true }).extend({ shareholderId: z.string().uuid() });

async function auditCompany(companyId: string | null, action: string, entityType: string, entityId: string, values?: { oldValues?: Prisma.InputJsonValue; newValues?: Prisma.InputJsonValue }) {
  const session = await requireSession();
  await db.auditLog.create({ data: { actorId: session.userId, companyId, action, entityType, entityId, requestId: randomUUID(), ...values } });
}

export async function updateUplineAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("uplines.update");
  const parsed = updateUplineSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message };
  const upline = await db.upline.findFirst({ where: { id: parsed.data.uplineId, deletedAt: null } });
  if (!upline) return { status: "error", message: "This upline no longer exists." };
  await requireCompanyAccess(upline.companyId, "FULL");
  try { await db.upline.update({ where: { id: upline.id }, data: { name: parsed.data.name, normalizedName: normalizeName(parsed.data.name), percentageRate: parsed.data.percentageRate } }); }
  catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "An upline with this name already exists." }; throw error; }
  await auditCompany(upline.companyId, "upline.update", "Upline", upline.id, { oldValues: { name: upline.name, percentageRate: upline.percentageRate.toString() }, newValues: { name: parsed.data.name, percentageRate: parsed.data.percentageRate } });
  revalidatePath(`/companies/${upline.companyId}`);
  return { status: "success", message: "Upline updated." };
}

export async function setUplineStatusAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("uplines.update");
  const uplineId = String(formData.get("uplineId") || "");
  const status = formData.get("status") === "ACTIVE" ? "ACTIVE" : "INACTIVE";
  const upline = await db.upline.findFirst({ where: { id: uplineId, deletedAt: null } });
  if (!upline) return { status: "error", message: "This upline no longer exists." };
  await requireCompanyAccess(upline.companyId, "FULL");
  await db.upline.update({ where: { id: upline.id }, data: { status } });
  await auditCompany(upline.companyId, `upline.${status === "ACTIVE" ? "activate" : "deactivate"}`, "Upline", upline.id, { newValues: { status } });
  revalidatePath(`/companies/${upline.companyId}`);
  return { status: "success" };
}

export async function deleteUplineAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("uplines.delete");
  const uplineId = String(formData.get("uplineId") || "");
  const upline = await db.upline.findFirst({ where: { id: uplineId, deletedAt: null }, include: { _count: { select: { entries: true, ledgerLines: true, groups: true } } } });
  if (!upline) return { status: "error", message: "This upline no longer exists." };
  await requireCompanyAccess(upline.companyId, "FULL");
  if (upline._count.entries || upline._count.ledgerLines) return { status: "error", message: "This upline has ledger history and cannot be removed. Deactivate it instead." };
  if (upline._count.groups) return { status: "error", message: "Remove this upline from its groups first." };
  if (!upline.currentBalance.isZero()) return { status: "error", message: "Clear the balance before removing this upline." };
  await db.upline.update({ where: { id: upline.id }, data: { deletedAt: new Date(), status: "INACTIVE", normalizedName: `${upline.normalizedName}~deleted-${upline.id.slice(0, 8)}` } });
  await auditCompany(upline.companyId, "upline.delete", "Upline", upline.id, { oldValues: { name: upline.name } });
  revalidatePath(`/companies/${upline.companyId}`);
  return { status: "success", message: `${upline.name} was removed.` };
}

export async function updateShareholderAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.update");
  const parsed = updateShareholderSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message };
  const shareholder = await db.shareholder.findFirst({ where: { id: parsed.data.shareholderId, deletedAt: null } });
  if (!shareholder) return { status: "error", message: "This shareholder no longer exists." };
  await requireCompanyAccess(shareholder.companyId, "FULL");
  const percentChanged = !shareholder.percentage.eq(String(parsed.data.percentage));
  try {
    await db.$transaction(async (tx) => {
      const updated = await tx.shareholder.update({ where: { id: shareholder.id }, data: { name: parsed.data.name, normalizedName: normalizeName(parsed.data.name), percentage: parsed.data.percentage, phone: parsed.data.phone ? normalizePhone(parsed.data.phone) : null, email: parsed.data.email ? normalizeEmail(parsed.data.email) : null } });
      const session = await requireSession();
      if (updated.normalizedName !== shareholder.normalizedName) await unlinkOwnerFromShareholder(tx, shareholder.companyId, shareholder.normalizedName);
      await linkOwnerFromShareholder(tx, updated, session.userId);
    });
  }
  catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "A shareholder with this name already exists." };
    if (overHundred(error)) return { status: "error", message: "Active shareholder percentages cannot exceed 100 percent." };
    throw error;
  }
  await auditCompany(shareholder.companyId, "shareholder.update", "Shareholder", shareholder.id, { oldValues: { name: shareholder.name, percentage: shareholder.percentage.toString() }, newValues: { name: parsed.data.name, percentage: parsed.data.percentage } });
  revalidatePath(`/companies/${shareholder.companyId}`);
  revalidatePath("/owners");
  return { status: "success", message: percentChanged ? "Shareholder updated. The new share applies to settlements from now on." : "Shareholder updated." };
}

export async function setShareholderStatusAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.update");
  const shareholderId = String(formData.get("shareholderId") || "");
  const status = formData.get("status") === "ACTIVE" ? "ACTIVE" : "INACTIVE";
  const shareholder = await db.shareholder.findFirst({ where: { id: shareholderId, deletedAt: null } });
  if (!shareholder) return { status: "error", message: "This shareholder no longer exists." };
  await requireCompanyAccess(shareholder.companyId, "FULL");
  try { await db.shareholder.update({ where: { id: shareholder.id }, data: { status } }); }
  catch (error) { if (overHundred(error)) return { status: "error", message: "Active shareholder percentages cannot exceed 100 percent." }; throw error; }
  await auditCompany(shareholder.companyId, `shareholder.${status === "ACTIVE" ? "activate" : "deactivate"}`, "Shareholder", shareholder.id, { newValues: { status } });
  revalidatePath(`/companies/${shareholder.companyId}`);
  return { status: "success" };
}

export async function deleteShareholderAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.delete");
  const shareholderId = String(formData.get("shareholderId") || "");
  const shareholder = await db.shareholder.findFirst({ where: { id: shareholderId, deletedAt: null }, include: { _count: { select: { entries: true } } } });
  if (!shareholder) return { status: "error", message: "This shareholder no longer exists." };
  await requireCompanyAccess(shareholder.companyId, "FULL");
  if (shareholder._count.entries) return { status: "error", message: "This shareholder has profit entries and cannot be removed. Deactivate it instead." };
  if (!shareholder.currentBalance.isZero()) return { status: "error", message: "Clear the balance before removing this shareholder." };
  await db.$transaction(async (tx) => {
    await unlinkOwnerFromShareholder(tx, shareholder.companyId, shareholder.normalizedName);
    await tx.shareholder.update({ where: { id: shareholder.id }, data: { deletedAt: new Date(), status: "INACTIVE", normalizedName: `${shareholder.normalizedName}~deleted-${shareholder.id.slice(0, 8)}` } });
  });
  await auditCompany(shareholder.companyId, "shareholder.delete", "Shareholder", shareholder.id, { oldValues: { name: shareholder.name } });
  revalidatePath(`/companies/${shareholder.companyId}`);
  revalidatePath("/owners");
  return { status: "success", message: `${shareholder.name} was removed.` };
}

export async function unassignShareholderAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("shareholders.delete");
  const shareholderId = String(formData.get("shareholderId") || "");
  const shareholder = await db.shareholder.findFirst({ where: { id: shareholderId, deletedAt: null } });
  if (!shareholder) return { status: "error", message: "This shareholder no longer exists." };
  await requireCompanyAccess(shareholder.companyId, "FULL");
  if (!shareholder.currentBalance.isZero()) return { status: "error", message: "Clear the balance before unassigning this shareholder." };
  await db.$transaction(async (tx) => {
    await unlinkOwnerFromShareholder(tx, shareholder.companyId, shareholder.normalizedName);
    await tx.shareholder.update({ where: { id: shareholder.id }, data: { deletedAt: new Date(), status: "INACTIVE", normalizedName: `${shareholder.normalizedName}~deleted-${shareholder.id.slice(0, 8)}` } });
  });
  await auditCompany(shareholder.companyId, "shareholder.unassign", "Shareholder", shareholder.id, { oldValues: { name: shareholder.name, percentage: shareholder.percentage.toString() } });
  revalidatePath(`/companies/${shareholder.companyId}`);
  revalidatePath("/owners");
  return { status: "success", message: `${shareholder.name} was unassigned.` };
}
