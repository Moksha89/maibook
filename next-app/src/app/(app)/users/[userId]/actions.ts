"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { forbidden, notFound } from "next/navigation";
import { z } from "zod";

import type { ActionState } from "@/lib/actions/types";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { applyCreateRights, CREATE_RIGHT_KEYS, createRightsFromForm, isCreateRightKey, newlyGrantedCreateRights } from "@/lib/auth/create-rights";
import { assignmentsFromFormChecked, replaceUserAssignments } from "@/lib/auth/site-group-access";
import { actorCompanyScope, actorPartnerScope, grantEscalationError } from "@/lib/auth/grant-scope";
import { grantsOfRow } from "@/lib/auth/company-grants";
import { companyGrantRows, partnerGrantRows, roleCeiling, roleCreateHolds } from "@/lib/auth/user-grant-rows";
import { grantsOfRow as partnerGrantsOfRow } from "@/lib/auth/partner-grants";
import { updateUserSchema } from "@/lib/validation/user";
import { requireSession } from "@/lib/auth/session";
import { canManageUser, isAdmin, isEmployeeOnly, isManager, isSuperAdmin } from "@/lib/auth/user-guards";
import { db } from "@/lib/db";

import { changeUserStatusAction, revokeUserSessionsAction } from "../actions";

const uuid = z.string().uuid();

/** Loads the target user and refuses when a non-SuperAdmin tries to act on a SuperAdmin or another Admin account. */
async function assertCanManage(actor: Awaited<ReturnType<typeof requireSession>>, userId: string) {
  const target = await db.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { role: { select: { key: true } } } } } });
  if (!target) notFound();
  if (!canManageUser(isSuperAdmin(actor.user), isSuperAdmin(target), isAdmin(target), target.id === actor.userId, isEmployeeOnly(actor.user), isManager(target))) forbidden();
  return target;
}

/**
 * Users → user detail: revokes one registered device and every session on it, which frees that device slot.
 * Needs users.revoke_sessions and the same SuperAdmin protection as revoke-all. Audited as user.device.revoke.
 */
export async function revokeUserDeviceAction(formData: FormData) {
  await requirePermission("users.revoke_sessions");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  const deviceId = String(formData.get("deviceId") || "");
  if (!uuid.safeParse(userId).success || !uuid.safeParse(deviceId).success) notFound();
  await assertCanManage(actor, userId);
  const device = await db.deviceRegistration.findFirst({ where: { id: deviceId, userId }, select: { id: true, fingerprint: true, name: true, revokedAt: true } });
  if (!device) notFound();
  if (!device.revokedAt) {
    const now = new Date();
    await db.$transaction([
      db.deviceRegistration.updateMany({ where: { id: device.id, userId }, data: { revokedAt: now } }),
      db.session.updateMany({ where: { userId, deviceId: device.id, revokedAt: null }, data: { revokedAt: now } }),
      db.auditLog.create({ data: { actorId: actor.userId, action: "user.device.revoke", entityType: "User", entityId: userId, requestId: randomUUID(), newValues: { deviceId: device.id, fingerprint: device.fingerprint, name: device.name } } }),
    ]);
  }
  revalidatePath("/users");
  revalidatePath(`/users/${userId}`);
}

/** Same status change as the users list, then refresh this detail page. */
export async function changeUserStatusFromDetailAction(formData: FormData) {
  await changeUserStatusAction(formData);
  const userId = String(formData.get("userId") || "");
  if (uuid.safeParse(userId).success) revalidatePath(`/users/${userId}`);
}

/** Same revoke-all as the users list, then refresh this detail page. */
export async function revokeUserSessionsFromDetailAction(formData: FormData) {
  await revokeUserSessionsAction(formData);
  const userId = String(formData.get("userId") || "");
  if (uuid.safeParse(userId).success) revalidatePath(`/users/${userId}`);
}

/**
 * User detail → access tabs: saves the per-company grants from any tab (company levels, Custom toggles for entries / settlements / reports /
 * expenses / agents / IDs / company edit / Send WhatsApp). Exactly the Edit form's rules: users.update, SuperAdmin/Admin protection, the
 * target's CURRENT role ceiling, action-needs-view, no granting beyond what the actor holds (grantEscalationError), access the target has
 * on companies outside the actor's scope left untouched, sessions untouched, audited as user.access.update.
 */
export async function updateUserCompanyGrantsAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.update");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  if (!uuid.safeParse(userId).success) return { status: "error", message: "This user no longer exists." };
  await assertCanManage(actor, userId);
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { role: { select: { id: true, key: true } } } }, companyAccess: { select: { companyId: true, level: true, permissions: true } } } });
  const role = user?.roles[0]?.role;
  if (!user || !role) return { status: "error", message: "This user has no role." };
  if (role.key === "superadmin") return { status: "error", message: "A SuperAdmin already has every company." };
  const accessRows = companyGrantRows(formData, await roleCeiling(role.id, role.key));
  const escalation = await grantEscalationError({ companyRows: accessRows, partnerRows: [], existingCompanies: user.companyAccess.map((row) => ({ companyId: row.companyId, level: row.level, grants: grantsOfRow(row) })) });
  if (escalation) return { status: "error", message: escalation };
  const companyScope = isSuperAdmin(actor.user) ? null : await actorCompanyScope();
  if (companyScope && accessRows.some((row) => !companyScope.includes(row.companyId))) return { status: "error", message: "You can only give access to companies you hold." };
  const existingCompanies = new Set((await db.company.findMany({ where: { id: { in: accessRows.map((row) => row.companyId) }, deletedAt: null }, select: { id: true } })).map((row) => row.id));
  if (accessRows.some((row) => !existingCompanies.has(row.companyId))) return { status: "error", message: "One of the selected companies is unavailable." };
  await db.$transaction([
    db.companyAccess.deleteMany({ where: { userId, ...(companyScope ? { companyId: { in: companyScope } } : {}) } }),
    db.companyAccess.createMany({ data: accessRows.map((row) => ({ userId, companyId: row.companyId, level: row.level, permissions: row.permissions })) }),
    db.auditLog.create({ data: { actorId: actor.userId, action: "user.access.update", entityType: "User", entityId: userId, requestId: randomUUID(), oldValues: { companyGrants: user.companyAccess.map((row) => ({ companyId: row.companyId, level: row.level, permissions: row.permissions })) } as never, newValues: { companyGrants: accessRows.map((row) => ({ companyId: row.companyId, level: row.level, permissions: row.permissions })) } as never } }),
  ]);
  revalidatePath("/users");
  revalidatePath(`/users/${userId}`);
  return { status: "success", message: "Access saved." };
}

/**
 * User detail → Partner access tab: saves the per-partner grants (owner_access) of an ADMIN user. Allowed only when the editor is an Admin or
 * SuperAdmin AND the target is an Admin (any other target role is refused, whatever the payload says); users.update, Admin protection
 * (only a SuperAdmin acts on another Admin; an Admin only on themselves), the target's CURRENT role ceiling, action-needs-view, no granting
 * beyond what the editor holds, grants on partners the editor cannot see left untouched, audited as user.partner_access.update.
 * Company-derived partner access is not touched here; it is the other half of the union and is changed in Company access.
 */
export async function updateUserPartnerGrantsAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.update");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  if (!uuid.safeParse(userId).success) return { status: "error", message: "This user no longer exists." };
  await assertCanManage(actor, userId);
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { role: { select: { id: true, key: true } } } } } });
  const role = user?.roles[0]?.role;
  if (!user || !role) return { status: "error", message: "This user has no role." };
  if (!formData.has("partnerGrants")) return { status: "error", message: "Nothing to save." };
  const partner = await partnerGrantRows(formData, actor.user.roles.map(({ role: item }) => item.key), role.id, role.key);
  if (partner.error) return { status: "error", message: partner.error };
  if (!partner.replace) return { status: "error", message: role.key === "superadmin" ? "A SuperAdmin already sees every partner." : "Only Admins have per-partner access." };
  const existing = await db.ownerAccess.findMany({ where: { userId }, select: { ownerId: true, level: true, permissions: true } });
  const escalation = await grantEscalationError({ companyRows: [], partnerRows: partner.rows, existingPartners: existing.map((row) => ({ ownerId: row.ownerId, level: row.level, grants: partnerGrantsOfRow(row) })) });
  if (escalation) return { status: "error", message: escalation };
  const partnerScope = isSuperAdmin(actor.user) ? null : await actorPartnerScope();
  if (partnerScope && partner.rows.some((row) => !partnerScope.includes(row.ownerId))) return { status: "error", message: "You can only give access to partners you can see." };
  await db.$transaction([
    db.ownerAccess.deleteMany({ where: { userId, ...(partnerScope ? { ownerId: { in: partnerScope } } : {}) } }),
    db.ownerAccess.createMany({ data: partner.rows.map((row) => ({ userId, ownerId: row.ownerId, level: row.level, permissions: row.permissions })) }),
    db.auditLog.create({ data: { actorId: actor.userId, action: "user.partner_access.update", entityType: "User", entityId: userId, requestId: randomUUID(), oldValues: { partnerGrants: existing.map((row) => ({ ownerId: row.ownerId, level: row.level, permissions: row.permissions })) } as never, newValues: { partnerGrants: partner.rows.map((row) => ({ ownerId: row.ownerId, level: row.level, permissions: row.grants })) } as never } }),
  ]);
  revalidatePath("/users");
  revalidatePath(`/users/${userId}`);
  return { status: "success", message: "Partner access saved." };
}

const limitsSchema = updateUserSchema.pick({ userId: true, maxDevices: true, expiresAt: true });

/** User detail → Devices & security: device limit (1–10) and account expiry. Same validation, protection and audit as the Edit form. */
export async function updateUserLimitsAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.update");
  const parsed = limitsSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message, fieldErrors: parsed.error.flatten().fieldErrors };
  const actor = await requireSession();
  await assertCanManage(actor, parsed.data.userId);
  const before = await db.user.findUniqueOrThrow({ where: { id: parsed.data.userId }, select: { maxDevices: true, expiresAt: true } });
  await db.$transaction([
    db.user.update({ where: { id: parsed.data.userId }, data: { maxDevices: parsed.data.maxDevices, expiresAt: parsed.data.expiresAt ?? null } }),
    db.auditLog.create({ data: { actorId: actor.userId, action: "user.update", entityType: "User", entityId: parsed.data.userId, requestId: randomUUID(), oldValues: { maxDevices: before.maxDevices, expiresAt: before.expiresAt }, newValues: { maxDevices: parsed.data.maxDevices, expiresAt: parsed.data.expiresAt ?? null } } }),
  ]);
  revalidatePath("/users");
  revalidatePath(`/users/${parsed.data.userId}`);
  return { status: "success", message: "Device limit and expiry saved." };
}

/**
 * User detail → Other access: sets "Can create companies / sites / upline groups" for one user. users.update, SuperAdmin/Admin protection
 * (assertCanManage), a SuperAdmin target is refused (already holds everything), an editor can only switch ON a right they hold themselves
 * ("You cannot grant a permission you do not have"), and only these three keys are touched (every other override stays). Rights the target's
 * role already includes are never stored. Audited as user.create_rights.update with the before / after list.
 */
export async function updateUserCreateRightsAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.update");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  if (!uuid.safeParse(userId).success) return { status: "error", message: "This user no longer exists." };
  await assertCanManage(actor, userId);
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { role: { select: { id: true, key: true } } } } } });
  const role = user?.roles[0]?.role;
  if (!user || !role) return { status: "error", message: "This user has no role." };
  if (role.key === "superadmin") return { status: "error", message: "A SuperAdmin already holds every create right." };
  const previous = await db.userPermissionOverride.findMany({ where: { userId, permission: { key: { in: [...CREATE_RIGHT_KEYS, "users.read"] } } }, select: { permissionId: true, effect: true, permission: { select: { key: true } } } });
  const previousKeyed = previous.map((row) => ({ key: row.permission.key, effect: row.effect }));
  const desired = createRightsFromForm(formData);
  const holds = await roleCreateHolds(role.id, role.key);
  if (!isSuperAdmin(actor.user)) {
    for (const key of newlyGrantedCreateRights(desired, holds, previousKeyed)) if (!(await hasPermission(key))) return { status: "error", message: "You cannot grant a permission you do not have." };
  }
  const next = applyCreateRights(previousKeyed, desired, holds, previousKeyed).filter((item) => isCreateRightKey(item.key));
  const permissions = await db.permission.findMany({ where: { key: { in: [...CREATE_RIGHT_KEYS, "users.read"] } }, select: { id: true, key: true } });
  const rows = next.flatMap((item) => { const permission = permissions.find((row) => row.key === item.key); return permission ? [{ userId, permissionId: permission.id, effect: item.effect }] : []; });
  const granted = (list: readonly { key: string; effect: string }[]) => list.filter((item) => item.effect === "GRANT").map((item) => item.key).sort();
  await db.$transaction([
    db.userPermissionOverride.deleteMany({ where: { userId, permission: { key: { in: [...CREATE_RIGHT_KEYS, "users.read"] } } } }),
    db.userPermissionOverride.createMany({ data: rows }),
    db.auditLog.create({ data: { actorId: actor.userId, action: "user.create_rights.update", entityType: "User", entityId: userId, requestId: randomUUID(), oldValues: { createRights: granted(previousKeyed) }, newValues: { createRights: granted(next) } } }),
  ]);
  revalidatePath("/users");
  revalidatePath(`/users/${userId}`);
  return { status: "success", message: "Create rights saved." };
}


/**
 * User detail → Other access: sets the Employee's site and upline-group assignments (READ or FULL). users.update, SuperAdmin/Admin protection,
 * Employees can only manage other Employees, an editor can only assign records they can see at no higher level than they hold, and the site / group
 * records themselves are never deleted. Privileged targets (Manager / Admin / SuperAdmin) are refused. Audited as user.assignments.update.
 */
export async function updateUserAssignmentsAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("users.update");
  const actor = await requireSession();
  const userId = String(formData.get("userId") || "");
  if (!uuid.safeParse(userId).success) return { status: "error", message: "This user no longer exists." };
  await assertCanManage(actor, userId);
  const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, roles: { select: { role: { select: { key: true } } } } } });
  const role = user?.roles[0]?.role;
  if (!user || !role) return { status: "error", message: "This user has no role." };
  if (["superadmin", "admin", "manager"].includes(role.key)) return { status: "error", message: "Site and group assignments only apply to Employees." };
  const checked = await assignmentsFromFormChecked(formData);
  if ("error" in checked) return { status: "error", message: checked.error };
  const previous = {
    sites: Object.fromEntries((await db.userSiteAccess.findMany({ where: { userId }, select: { siteId: true, level: true } })).map((row) => [row.siteId, row.level])),
    groups: Object.fromEntries((await db.userUplineGroupAccess.findMany({ where: { userId }, select: { groupId: true, level: true } })).map((row) => [row.groupId, row.level])),
  };
  await replaceUserAssignments(userId, checked.sites, checked.groups);
  await db.auditLog.create({ data: { actorId: actor.userId, action: "user.assignments.update", entityType: "User", entityId: userId, requestId: randomUUID(), oldValues: previous, newValues: { siteAssignments: checked.sites, groupAssignments: checked.groups } } });
  revalidatePath("/users");
  revalidatePath(`/users/${userId}`);
  return { status: "success", message: "Assignments saved." };
}
