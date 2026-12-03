import "server-only";

import { cache } from "react";

import { db } from "@/lib/db";
import { forbidden } from "next/navigation";
import { CAPABILITY_PERMISSION, grantsOfRow, type CapabilityKey } from "./company-grants";
import { requireSession } from "./session";

export const hasPermission = cache(async function hasPermission(permissionKey: string) {
  const session = await requireSession();
  if (session.user.roles.some(({ role }) => role.key === "superadmin")) return true;

  const override = session.user.permissionOverrides.find(
    ({ permission }) => permission.key === permissionKey,
  );
  if (override) return override.effect === "GRANT";

  const roleIds = session.user.roles.map(({ roleId }) => roleId);
  return Boolean(
    await db.rolePermission.findFirst({
      where: { roleId: { in: roleIds }, permission: { key: permissionKey } },
      select: { roleId: true },
    }),
  );
});

export async function requirePermission(permissionKey: string) {
  if (!(await hasPermission(permissionKey))) forbidden();
}

/** 403 unless at least one of the permissions is held (e.g. a list page opened by "can view" OR "can create"). */
export async function requireAnyPermission(...permissionKeys: string[]) {
  for (const key of permissionKeys) if (await hasPermission(key)) return;
  forbidden();
}

/** The signed-in user's ROLE holds the permission (personal overrides ignored). SuperAdmin always does. */
export async function roleHoldsPermission(permissionKey: string) {
  const session = await requireSession();
  if (session.user.roles.some(({ role }) => role.key === "superadmin")) return true;
  const roleIds = session.user.roles.map(({ roleId }) => roleId);
  return Boolean(await db.rolePermission.findFirst({ where: { roleId: { in: roleIds }, permission: { key: permissionKey } }, select: { roleId: true } }));
}

/**
 * True when the user holds a create right ONLY through the personal "Can create ..." toggle (a GRANT override) and not through the role. Such a user is
 * "scoped": whatever they create must be tied to a company they hold FULL access on (see create-rights.ts). Role holders (SuperAdmin, Admin, Manager) are not.
 */
export async function createRightIsScoped(permissionKey: string) {
  return !(await roleHoldsPermission(permissionKey)) && (await hasPermission(permissionKey));
}

export async function requireCompanyAccess(companyId: string, required: "READ" | "FULL" = "READ") {
  const session = await requireSession();
  if (session.user.roles.some(({ role }) => role.key === "superadmin")) return;

  const access = await db.companyAccess.findUnique({
    where: { userId_companyId: { userId: session.userId, companyId } },
  });
  if (!access || (required === "FULL" && access.level !== "FULL")) forbidden();
}

const isSuper = (session: Awaited<ReturnType<typeof requireSession>>) => session.user.roles.some(({ role }) => role.key === "superadmin");

/**
 * Granular per-company capability (entries / settlements / reports × view / create / edit / delete).
 * Allowed only when BOTH the user's role (or personal override) holds the matching permission AND the user's grant row for that company has the toggle on.
 * SuperAdmin passes everything. A missing grant row = no access at all.
 */
export async function hasCompanyCapability(companyId: string, capability: CapabilityKey): Promise<boolean> {
  const session = await requireSession();
  if (isSuper(session)) return true;
  if (!(await hasPermission(CAPABILITY_PERMISSION[capability]))) return false;
  const row = await db.companyAccess.findUnique({ where: { userId_companyId: { userId: session.userId, companyId } }, select: { level: true, permissions: true } });
  if (!row) return false;
  return grantsOfRow(row)[capability];
}

export async function requireCompanyCapability(companyId: string, capability: CapabilityKey) {
  if (!(await hasCompanyCapability(companyId, capability))) forbidden();
}

/** Several capabilities at once (e.g. sending a ledger report needs reports_create AND entries_view). */
export async function requireCompanyCapabilities(companyId: string, ...capabilities: CapabilityKey[]) {
  for (const capability of capabilities) await requireCompanyCapability(companyId, capability);
}

/** Companies where the signed-in user holds a capability: `null` = every company (SuperAdmin), otherwise the explicit ids (possibly none). */
export async function companyIdsWithCapability(capability: CapabilityKey): Promise<string[] | null> {
  const session = await requireSession();
  if (isSuper(session)) return null;
  if (!(await hasPermission(CAPABILITY_PERMISSION[capability]))) return [];
  const rows = await db.companyAccess.findMany({ where: { userId: session.userId }, select: { companyId: true, level: true, permissions: true } });
  return rows.filter((row) => grantsOfRow(row)[capability]).map((row) => row.companyId);
}

/**
 * Companies where the user holds the company-level FULL grant (the level agent / ID / company record changes need on the server). `null` = every company (SuperAdmin).
 * The UI uses it to show create / edit buttons only where the server would accept them.
 */
export async function fullAccessCompanyIds(): Promise<string[] | null> {
  const session = await requireSession();
  if (isSuper(session)) return null;
  const rows = await db.companyAccess.findMany({ where: { userId: session.userId, level: "FULL", company: { deletedAt: null } }, select: { companyId: true } });
  return rows.map((row) => row.companyId);
}

/** Prisma `CompanyWhereInput` limiting a company query to the companies where the user holds the capability (SuperAdmin: no limit). */
export async function companyScopeFor(capability: CapabilityKey): Promise<{ id?: { in: string[] } }> {
  const ids = await companyIdsWithCapability(capability);
  return ids === null ? {} : { id: { in: ids } };
}

/** Companies the signed-in user may see: `null` means every company (SuperAdmin), otherwise the explicit company grants. */
export const accessibleCompanyIds = cache(async function accessibleCompanyIds(): Promise<string[] | null> {
  const session = await requireSession();
  if (session.user.roles.some(({ role }) => role.key === "superadmin")) return null;
  const rows = await db.companyAccess.findMany({ where: { userId: session.userId }, select: { companyId: true } });
  return rows.map(({ companyId }) => companyId);
});

/**
 * Groups and sites are shared records, so a non-SuperAdmin sees only the ones tied to companies they can access:
 *   - a group is linked when it belongs to one of their companies, has an upline member of one, or has a site holding one of their IDs;
 *   - a site is linked when it holds an ID of one of their companies or sits in a linked group.
 * Brand-new records nothing points at yet (an empty group, a site with no IDs and no group) stay visible so they can be set up; their
 * upline percentages stay hidden until they are linked. `null` companyIds means SuperAdmin (everything).
 */
export function groupLinkedWhere(companyIds: string[]) {
  return {
    OR: [
      { company: { deletedAt: null, id: { in: companyIds } } },
      { members: { some: { upline: { companyId: { in: companyIds } } } } },
      { sites: { some: { identifiers: { some: { deletedAt: null, companyId: { in: companyIds } } } } } },
    ],
  };
}

export function groupAccessWhere(companyIds: string[] | null) {
  if (companyIds === null) return {};
  return { OR: [groupLinkedWhere(companyIds), { companyId: null, members: { none: {} }, sites: { none: {} } }] };
}

export function siteLinkedWhere(companyIds: string[]) {
  return { OR: [{ identifiers: { some: { deletedAt: null, companyId: { in: companyIds } } } }, { uplineGroup: groupLinkedWhere(companyIds) }] };
}

export function siteAccessWhere(companyIds: string[] | null) {
  if (companyIds === null) return {};
  return { OR: [siteLinkedWhere(companyIds), { uplineGroupId: null, identifiers: { none: {} } }] };
}

/** 403 unless the signed-in user may see this upline group (company scope AND, for Employees, an assignment plus Can access upline groups). */
export async function requireGroupVisible(groupId: string) {
  const { assertGroupVisible } = await import("./site-group-access");
  await assertGroupVisible(groupId);
}

/** 403 unless the signed-in user may see this site (company scope AND, for Employees, an assignment plus Can access sites). */
export async function requireSiteVisible(siteId: string) {
  const { assertSiteVisible } = await import("./site-group-access");
  await assertSiteVisible(siteId);
}

export async function requireGroupAccess(companyId: string | null, required: "READ" | "FULL" = "READ") {
  if (!companyId) return;
  await requireCompanyAccess(companyId, required);
}
