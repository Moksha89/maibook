"use server";

import { randomUUID } from "node:crypto";
import { hash } from "bcryptjs";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { forbidden, notFound } from "next/navigation";

import type { ActionState } from "@/lib/actions/types";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { applyCreateRights, assignmentsPresent, CREATE_RIGHT_KEYS, createRightsFromForm, isCreateRightKey, newlyGrantedCreateRights, type CreateRightKey } from "@/lib/auth/create-rights";
import { assignmentsFromFormChecked, replaceUserAssignments } from "@/lib/auth/site-group-access";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { normalizeEmail, normalizeName, normalizePhone } from "@/lib/domain/normalization";
import { createUserSchema, updateUserSchema } from "@/lib/validation/user";
import { canAssignRole, canManageUser, isAdmin, isEmployeeOnly, isManager, isSuperAdmin } from "@/lib/auth/user-guards";
import { actorCompanyScope, actorPartnerScope, grantEscalationError } from "@/lib/auth/grant-scope";
import { grantsOfRow } from "@/lib/auth/company-grants";
import { companyGrantRows, partnerGrantRows, roleCeiling, roleCreateHolds } from "@/lib/auth/user-grant-rows";
import { grantsOfRow as partnerGrantsOfRow, type GrantSet as PartnerGrantSet } from "@/lib/auth/partner-grants";

/** Loads the target user and refuses when a non-SuperAdmin tries to act on a SuperAdmin or another Admin account (an Admin may act on their own). */
async function assertCanManage(actor: Awaited<ReturnType<typeof requireSession>>, userId: string) {
  const target = await db.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { role: { select: { key: true } } } } } });
  if (!target) notFound();
  // Only a SuperAdmin may act on a SuperAdmin or Admin account: anyone else gets the standard 403 page.
  if (!canManageUser(isSuperAdmin(actor.user), isSuperAdmin(target), isAdmin(target), target.id === actor.userId, isEmployeeOnly(actor.user), isManager(target))) forbidden();
  return target;
}

/** A non-SuperAdmin can only switch on a create right they hold themselves ("You cannot grant a permission you do not have"). */
async function createRightsEscalationError(keys: readonly CreateRightKey[], actorIsSuperAdmin: boolean): Promise<string | null> {
  if (actorIsSuperAdmin) return null;
  for (const key of keys) if (!(await hasPermission(key))) return "You cannot grant a permission you do not have.";
  return null;
}

export async function createUserAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.create");
  const parsed = createUserSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  const actor = await requireSession();
  const role = await db.role.findUnique({ where: { id: parsed.data.roleId }, select: { key: true } });
  if (!role) return { status: "error", message: "The selected role is unavailable." };
  if (!canAssignRole(isSuperAdmin(actor.user), role.key, undefined, isEmployeeOnly(actor.user))) return { status: "error", message: isEmployeeOnly(actor.user) ? "You can only create Employee accounts." : "Only a SuperAdmin can create a SuperAdmin or Admin account." };
  const accessRows = companyGrantRows(formData, await roleCeiling(parsed.data.roleId, role.key));
  const partner = await partnerGrantRows(formData, actor.user.roles.map(({ role: item }) => item.key), parsed.data.roleId, role.key);
  if (partner.error) return { status: "error", message: partner.error };
  const partnerRows = partner.rows;
  // A non-SuperAdmin can only hand out companies, partners and toggles they hold themselves.
  const escalation = await grantEscalationError({ companyRows: accessRows, partnerRows });
  if (escalation) return { status: "error", message: escalation };
  const companyIds = accessRows.map((row) => row.companyId);
  // "Can create companies / sites / upline groups": stored as personal GRANT overrides (skipped when the role already holds the right).
  const desiredCreate = createRightsFromForm(formData);
  const createHolds = await roleCreateHolds(parsed.data.roleId, role.key);
  const createError = await createRightsEscalationError(newlyGrantedCreateRights(desiredCreate, createHolds, []), isSuperAdmin(actor.user));
  if (createError) return { status: "error", message: createError };
  const wantsAssignments = assignmentsPresent(formData) && !["superadmin", "admin", "manager"].includes(role.key);
  const checkedAssignments = wantsAssignments ? await assignmentsFromFormChecked(formData) : null;
  if (checkedAssignments && "error" in checkedAssignments) return { status: "error", message: checkedAssignments.error };
  const createPermissions = await db.permission.findMany({ where: { key: { in: [...CREATE_RIGHT_KEYS, "users.read"] } }, select: { id: true, key: true } });
  const createOverrides = applyCreateRights([], desiredCreate, createHolds).flatMap((item) => { const permission = createPermissions.find((row) => row.key === item.key); return permission ? [{ permissionId: permission.id, effect: item.effect }] : []; });
  try {
    const user = await db.user.create({
      data: {
        username: parsed.data.username,
        normalizedUsername: normalizeName(parsed.data.username),
        displayName: parsed.data.displayName,
        email: parsed.data.email || null,
        normalizedEmail: parsed.data.email ? normalizeEmail(parsed.data.email) : null,
        phone: parsed.data.phone || null,
        normalizedPhone: parsed.data.phone ? normalizePhone(parsed.data.phone) : null,
        passwordHash: await hash(parsed.data.password, 12),
        maxDevices: parsed.data.maxDevices,
        expiresAt: parsed.data.expiresAt,
        roles: { create: { roleId: parsed.data.roleId } },
        ...(createOverrides.length ? { permissionOverrides: { create: createOverrides } } : {}),
        companyAccess: { create: accessRows.map((row) => ({ company: { connect: { id: row.companyId } }, level: row.level, permissions: row.permissions })) },
        ...(partnerRows.length ? { ownerAccess: { create: partnerRows.map((row) => ({ owner: { connect: { id: row.ownerId } }, level: row.level, permissions: row.permissions })) } } : {}),
      },
    });
    if (checkedAssignments && !("error" in checkedAssignments)) await replaceUserAssignments(user.id, checkedAssignments.sites, checkedAssignments.groups);
    await db.auditLog.create({ data: { actorId: actor.userId, action: "user.create", entityType: "User", entityId: user.id, requestId: randomUUID(), newValues: { username: user.username, createRights: createPermissions.filter((row) => createOverrides.some((item) => item.permissionId === row.id)).map((row) => row.key), siteAssignments: checkedAssignments && !("error" in checkedAssignments) ? checkedAssignments.sites : {}, groupAssignments: checkedAssignments && !("error" in checkedAssignments) ? checkedAssignments.groups : {}, roleId: parsed.data.roleId, companyIds, companyGrants: accessRows.map((row) => ({ companyId: row.companyId, level: row.level, permissions: row.permissions })), partnerGrants: partnerRows } } });
    revalidatePath("/users");
    return { status: "success", message: `${user.displayName} was created.` };
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "That username, email, or phone is already in use." };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") return { status: "error", message: "One of the selected companies or roles is unavailable." };
    throw error;
  }
}

export async function changeUserStatusAction(formData: FormData) {
  await requirePermission("users.update");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  const status = formData.get("status") === "ACTIVE" ? "ACTIVE" : "SUSPENDED";
  if (userId === actor.userId && status === "SUSPENDED") throw new Error("You cannot suspend your own account.");
  await assertCanManage(actor, userId);
  await db.$transaction([
    db.user.update({ where: { id: userId }, data: { status } }),
    ...(status === "SUSPENDED" ? [db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } })] : []),
    db.auditLog.create({ data: { actorId: actor.userId, action: `user.${status.toLowerCase()}`, entityType: "User", entityId: userId, requestId: randomUUID() } }),
  ]);
  revalidatePath("/users");
}

export async function revokeUserSessionsAction(formData: FormData) {
  await requirePermission("users.revoke_sessions");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  await assertCanManage(actor, userId);
  await db.$transaction([
    db.session.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    db.deviceRegistration.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } }),
    db.auditLog.create({ data: { actorId: actor.userId, action: "user.sessions.revoke", entityType: "User", entityId: userId, requestId: randomUUID() } }),
  ]);
  revalidatePath("/users");
}

export async function updateUserAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.update");
  const parsed = updateUserSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  const actor = await requireSession();
  const data = parsed.data;
  const user = await db.user.findUnique({ where: { id: data.userId }, include: { roles: { include: { role: true } }, companyAccess: true } });
  if (!user) return { status: "error", message: "This user no longer exists." };
  const actorIsSuperAdmin = isSuperAdmin(actor.user);
  const targetIsSuperAdmin = isSuperAdmin(user);
  if (!canManageUser(actorIsSuperAdmin, targetIsSuperAdmin, isAdmin(user), user.id === actor.userId, isEmployeeOnly(actor.user), isManager(user))) return { status: "error", message: isEmployeeOnly(actor.user) ? "You can only change Employee accounts." : "Only a SuperAdmin can change a SuperAdmin or Admin account." };
  const newRole = await db.role.findUnique({ where: { id: data.roleId } });
  if (!newRole) return { status: "error", message: "The selected role is unavailable." };
  if (!canAssignRole(actorIsSuperAdmin, newRole.key, user.roles[0]?.role.key, isEmployeeOnly(actor.user))) return { status: "error", message: isEmployeeOnly(actor.user) ? "You can only assign the Employee role." : "Only a SuperAdmin can grant the SuperAdmin or Admin role." };
  if (user.id === actor.userId && targetIsSuperAdmin && newRole.key !== "superadmin") return { status: "error", message: "You cannot remove your own SuperAdmin role." };
  const accessRows = companyGrantRows(formData, await roleCeiling(newRole.id, newRole.key));
  const partner = await partnerGrantRows(formData, actor.user.roles.map(({ role: item }) => item.key), newRole.id, newRole.key);
  if (partner.error) return { status: "error", message: partner.error };
  const partnerRows = partner.rows;
  const existingPartnerRows = partner.replace ? await db.ownerAccess.findMany({ where: { userId: user.id }, select: { ownerId: true, level: true, permissions: true } }) : [];
  const companyIds = accessRows.map((row) => row.companyId);
  // A non-SuperAdmin can only hand out companies, partners and toggles they hold themselves (what the target already has doesn't count as new).
  // Access the target holds on companies/partners the actor can't see is left untouched below.
  const escalation = await grantEscalationError({
    companyRows: accessRows, partnerRows,
    existingCompanies: user.companyAccess.map((row) => ({ companyId: row.companyId, level: row.level, grants: grantsOfRow(row) })),
    existingPartners: existingPartnerRows.map((row) => ({ ownerId: row.ownerId, level: row.level, grants: partnerGrantsOfRow(row) })),
  });
  if (escalation) return { status: "error", message: escalation };
  const companyScope = actorIsSuperAdmin ? null : await actorCompanyScope();
  const partnerScope = actorIsSuperAdmin ? null : await actorPartnerScope();
  const modules = [...new Set(formData.getAll("overrideModules").map(String))];
  const permissions = await db.permission.findMany({ select: { id: true, key: true, module: true } });
  const overrides = modules.flatMap((module) => {
    const effect = formData.get(`override.${module}`);
    if (effect !== "GRANT" && effect !== "DENY") return [];
    return permissions.filter((permission) => permission.module === module).map((permission) => ({ userId: user.id, permissionId: permission.id, key: permission.key, effect: effect as "GRANT" | "DENY" }));
  });
  // A non-SuperAdmin cannot hand out (to anyone, including themselves) a permission they do not hold.
  if (!actorIsSuperAdmin) {
    for (const override of overrides) if (override.effect === "GRANT" && !(await hasPermission(override.key))) return { status: "error", message: "You cannot grant a permission you do not have." };
  }
  // Create rights: authoritative when the form carried the toggles; otherwise the stored personal create-right overrides are kept as they are.
  const previousCreate = await db.userPermissionOverride.findMany({ where: { userId: user.id, permission: { key: { in: [...CREATE_RIGHT_KEYS] } } }, select: { permissionId: true, effect: true, permission: { select: { key: true } } } });
  const previousKeyed = previousCreate.map((row) => ({ key: row.permission.key, effect: row.effect }));
  const desiredCreate = createRightsFromForm(formData);
  let finalOverrides = overrides;
  if (formData.has("createRightsPresent")) {
    const createHolds = await roleCreateHolds(newRole.id, newRole.key);
    const createError = await createRightsEscalationError(newlyGrantedCreateRights(desiredCreate, createHolds, previousKeyed), actorIsSuperAdmin);
    if (createError) return { status: "error", message: createError };
    const next = applyCreateRights(overrides.map((item) => ({ key: item.key, effect: item.effect })), desiredCreate, createHolds, previousKeyed);
    finalOverrides = next.flatMap((item) => {
      const permission = permissions.find((row) => row.key === item.key);
      return permission ? [{ userId: user.id, permissionId: permission.id, key: item.key, effect: item.effect }] : [];
    });
  } else {
    finalOverrides = [...overrides, ...previousCreate.filter((row) => !overrides.some((item) => item.key === row.permission.key)).map((row) => ({ userId: user.id, permissionId: row.permissionId, key: row.permission.key, effect: row.effect }))];
  }
  const roleChanged = !user.roles.some(({ roleId }) => roleId === data.roleId) || user.roles.length !== 1;
  const passwordChanged = Boolean(data.newPassword);
  const wantsAssignmentsUpdate = assignmentsPresent(formData) && !["superadmin", "admin", "manager"].includes(newRole.key);
  const checkedAssignmentsUpdate = wantsAssignmentsUpdate ? await assignmentsFromFormChecked(formData) : null;
  if (checkedAssignmentsUpdate && "error" in checkedAssignmentsUpdate) return { status: "error", message: checkedAssignmentsUpdate.error };
  try {
    await db.$transaction([
      db.user.update({ where: { id: user.id }, data: { displayName: data.displayName, email: data.email || null, normalizedEmail: data.email ? normalizeEmail(data.email) : null, phone: data.phone || null, normalizedPhone: data.phone ? normalizePhone(data.phone) : null, maxDevices: data.maxDevices, expiresAt: data.expiresAt ?? null, otpEnabled: formData.has("otpEnabled"), ...(passwordChanged ? { passwordHash: await hash(data.newPassword!, 12), passwordChangedAt: new Date(), failedLoginAttempts: 0, lockedUntil: null } : {}) } }),
      db.userRole.deleteMany({ where: { userId: user.id } }),
      db.userRole.create({ data: { userId: user.id, roleId: data.roleId } }),
      db.companyAccess.deleteMany({ where: { userId: user.id, ...(companyScope ? { companyId: { in: companyScope } } : {}) } }),
      db.companyAccess.createMany({ data: accessRows.map((row) => ({ userId: user.id, companyId: row.companyId, level: row.level, permissions: row.permissions })) }),
      // Per-partner grants: replaced only for an Admin target when the form carried the partner matrix (other roles' rows are never touched).
      ...(partner.replace ? [
        db.ownerAccess.deleteMany({ where: { userId: user.id, ...(partnerScope ? { ownerId: { in: partnerScope } } : {}) } }),
        db.ownerAccess.createMany({ data: partnerRows.map((row) => ({ userId: user.id, ownerId: row.ownerId, level: row.level, permissions: row.permissions })) }),
      ] : []),
      db.userPermissionOverride.deleteMany({ where: { userId: user.id } }),
      db.userPermissionOverride.createMany({ data: finalOverrides.map(({ userId, permissionId, effect }) => ({ userId, permissionId, effect })) }),
      // Keep the signed-in admin's own session; everyone else must re-authenticate after a role or password change.
      ...(user.id !== actor.userId && (roleChanged || passwordChanged) ? [db.session.updateMany({ where: { userId: user.id, revokedAt: null }, data: { revokedAt: new Date() } })] : []),
      db.auditLog.create({ data: { actorId: actor.userId, action: "user.update", entityType: "User", entityId: user.id, requestId: randomUUID(), oldValues: { createRights: previousKeyed.filter((item) => item.effect === "GRANT").map((item) => item.key), roles: user.roles.map(({ role }) => role.key), maxDevices: user.maxDevices, companyIds: user.companyAccess.map((access) => access.companyId) }, newValues: { createRights: finalOverrides.filter((item) => isCreateRightKey(item.key) && item.effect === "GRANT").map((item) => item.key), siteAssignments: checkedAssignmentsUpdate && !("error" in checkedAssignmentsUpdate) ? checkedAssignmentsUpdate.sites : undefined, groupAssignments: checkedAssignmentsUpdate && !("error" in checkedAssignmentsUpdate) ? checkedAssignmentsUpdate.groups : undefined, role: newRole.key, maxDevices: data.maxDevices, otpEnabled: formData.has("otpEnabled"), expiresAt: data.expiresAt ?? null, companyIds, companyGrants: accessRows.map((row) => ({ companyId: row.companyId, level: row.level, permissions: row.permissions })), ...(partner.replace ? { partnerGrants: partnerRows.map((row) => ({ ownerId: row.ownerId, level: row.level, permissions: row.permissions })) } : {}), overriddenModules: modules, passwordReset: passwordChanged } } }),
    ]);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { status: "error", message: "That email or phone is already in use." };
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2003") return { status: "error", message: "One of the selected companies or roles is unavailable." };
    throw error;
  }
  if (checkedAssignmentsUpdate && !("error" in checkedAssignmentsUpdate)) await replaceUserAssignments(user.id, checkedAssignmentsUpdate.sites, checkedAssignmentsUpdate.groups);
  revalidatePath("/users");
  return { status: "success", message: `${data.displayName} was updated.` };
}
