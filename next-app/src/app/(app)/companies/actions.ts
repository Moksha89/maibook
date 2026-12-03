"use server";

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { requireCompanyAccess, requireCompanyCapability, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { creatorCompanyAccess } from "@/lib/auth/grant-subset";
import { isSuperAdmin } from "@/lib/auth/user-guards";
import { db } from "@/lib/db";
import { normalizeName } from "@/lib/domain/normalization";
import type { ActionState } from "@/lib/actions/types";
import { companySchema, updateCompanySchema } from "@/lib/validation/company";

function slugify(value: string) {
  const base = normalizeName(value).replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  return `${base || "company"}-${randomUUID().slice(0, 6)}`;
}

export async function createCompanyAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("companies.create");
  const session = await requireSession();
  const parsed = companySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", fieldErrors: parsed.error.flatten().fieldErrors };

  try {
    const company = await db.company.create({
      data: {
        name: parsed.data.name,
        normalizedName: normalizeName(parsed.data.name),
        slug: slugify(parsed.data.name),
        code: parsed.data.code || null,
        companyType: parsed.data.companyType,
        contactPhone: parsed.data.contactPhone || null,
        contactEmail: parsed.data.contactEmail || null,
        notes: parsed.data.notes || null,
        currency: parsed.data.currency,
        defaultRate: parsed.data.defaultRate === "" || parsed.data.defaultRate === undefined ? null : parsed.data.defaultRate,
        // The creator can open what they create: a non-SuperAdmin gets FULL access to the new company in this same create (one transaction).
        userAccess: creatorCompanyAccess(session.userId, isSuperAdmin(session.user)),
        auditLogs: { create: { actorId: session.userId, action: "company.create", entityType: "Company", requestId: randomUUID(), newValues: { name: parsed.data.name, code: parsed.data.code, companyType: parsed.data.companyType } } },
      },
    });
    revalidatePath("/", "layout");
    return { status: "success", message: `${company.name} was created.` };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "A company with this name or code already exists." };
    throw error;
  }
}

export async function changeCompanyStatusAction(formData: FormData) {
  await requirePermission("companies.update");
  const session = await requireSession();
  const companyId = String(formData.get("companyId") || "");
  await requireCompanyCapability(companyId, "company_edit");
  const status = formData.get("status") === "ACTIVE" ? "ACTIVE" : "INACTIVE";
  await db.company.update({
    where: { id: companyId },
    data: {
      status,
      auditLogs: { create: { actorId: session.userId, action: "company.status.update", entityType: "Company", requestId: randomUUID(), newValues: { status } } },
    },
  });
  revalidatePath("/companies");
}

export async function updateCompanyAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("companies.update");
  const parsed = updateCompanySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  await requireCompanyCapability(parsed.data.companyId, "company_edit");
  const session = await requireSession();
  const existing = await db.company.findFirst({ where: { id: parsed.data.companyId, deletedAt: null } });
  if (!existing) return { status: "error", message: "This company no longer exists." };
  const defaultRate = parsed.data.defaultRate === "" || parsed.data.defaultRate === undefined ? null : parsed.data.defaultRate;
  try {
    await db.company.update({
      where: { id: existing.id },
      data: {
        name: parsed.data.name,
        normalizedName: normalizeName(parsed.data.name),
        code: parsed.data.code || null,
        companyType: formData.has("companyType") ? parsed.data.companyType : undefined,
        contactPhone: formData.has("contactPhone") ? parsed.data.contactPhone || null : undefined,
        contactEmail: formData.has("contactEmail") ? parsed.data.contactEmail || null : undefined,
        notes: parsed.data.notes || null,
        currency: formData.has("currency") ? parsed.data.currency : undefined,
        defaultRate: formData.has("defaultRate") ? defaultRate : undefined,
        reportHeader: formData.has("reportHeader") ? parsed.data.reportHeader || null : undefined,
        reportFooter: formData.has("reportFooter") ? parsed.data.reportFooter || null : undefined,
        createdAt: formData.has("createdAt") && parsed.data.createdAt && existing.createdAt.toISOString().slice(0, 10) !== parsed.data.createdAt.toISOString().slice(0, 10) ? parsed.data.createdAt : undefined,
        auditLogs: { create: { actorId: session.userId, action: "company.update", entityType: "Company", requestId: randomUUID(), oldValues: { name: existing.name, code: existing.code, companyType: existing.companyType, currency: existing.currency, defaultRate: existing.defaultRate?.toString() ?? null }, newValues: { name: parsed.data.name, code: parsed.data.code || null, companyType: parsed.data.companyType ?? existing.companyType, currency: parsed.data.currency, defaultRate } } },
      },
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "A company with this name or code already exists." };
    throw error;
  }
  revalidatePath("/companies");
  revalidatePath(`/companies/${existing.id}`);
  return { status: "success", message: "Company updated." };
}

export async function setCompanyStatusAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await changeCompanyStatusAction(formData);
  return { status: "success" };
}

export async function deleteCompanyAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("companies.delete");
  const companyId = String(formData.get("companyId") || "");
  await requireCompanyAccess(companyId, "FULL");
  const session = await requireSession();
  const company = await db.company.findFirst({ where: { id: companyId, deletedAt: null }, include: { _count: { select: { ledgerEntries: true, settlements: true, expenses: { where: { deletedAt: null } } } } } });
  if (!company) return { status: "error", message: "This company no longer exists." };
  const [activeAgents, activeIdentifiers] = await Promise.all([db.companyAgent.count({ where: { companyId, removedAt: null } }), db.agentIdentifier.count({ where: { companyId, deletedAt: null } })]);
  if (company._count.ledgerEntries || company._count.settlements || company._count.expenses) return { status: "error", message: "This company has ledger, settlement or expense history and cannot be removed. Deactivate it instead." };
  if (activeAgents || activeIdentifiers) return { status: "error", message: "Remove its agents and IDs first, or deactivate the company." };
  const suffix = `~deleted-${company.id.slice(0, 8)}`;
  await db.company.update({
    where: { id: company.id },
    data: { deletedAt: new Date(), deletedById: session.userId, status: "INACTIVE", normalizedName: `${company.normalizedName}${suffix}`, slug: `${company.slug}${suffix}`, code: null, auditLogs: { create: { actorId: session.userId, action: "company.delete", entityType: "Company", requestId: randomUUID(), oldValues: { name: company.name, code: company.code } } } },
  });
  revalidatePath("/companies");
  revalidatePath("/dashboard");
  return { status: "success", message: `${company.name} was removed.` };
}
