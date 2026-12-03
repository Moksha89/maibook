import "server-only";

import { forbidden } from "next/navigation";
import type { AccessLevel, Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { accessibleCompanyIds, fullAccessCompanyIds, groupAccessWhere, hasPermission, requireAnyPermission, requireGroupAccess, requirePermission, siteAccessWhere } from "./permissions";
import { requireSession } from "./session";
import { assignmentsFromForm, type AssignmentLevel } from "./create-rights";

const PRIVILEGED = new Set(["superadmin", "admin", "manager"]);

/** True when the signed-in user is an Employee (or a custom role) — site/group assignments apply. Managers / Admins / SuperAdmins keep company scoping only. */
export async function assignmentsApply(): Promise<boolean> {
  const session = await requireSession();
  return !session.user.roles.some(({ role }) => PRIVILEGED.has(role.key));
}

/** Owners / Partners are hidden unless the signed-in user is an Admin or SuperAdmin (Employees and Managers included). */
export async function employeePartnersHidden(): Promise<boolean> {
  const session = await requireSession();
  const keys = session.user.roles.map(({ role }) => role.key);
  return !keys.includes("superadmin") && !keys.includes("admin");
}

/** Assignment rows only, ignoring the access-toggle that hides the Sites / Upline groups module. Used when a site is created under a group. */
async function rawAssignedIds(kind: "site" | "group", required?: AccessLevel): Promise<string[] | null> {
  if (!(await assignmentsApply())) return null;
  const session = await requireSession();
  if (kind === "site") {
    const rows = await db.userSiteAccess.findMany({ where: { userId: session.userId }, select: { siteId: true, level: true } });
    return rows.filter((row) => required !== "FULL" || row.level === "FULL").map((row) => row.siteId);
  }
  const rows = await db.userUplineGroupAccess.findMany({ where: { userId: session.userId }, select: { groupId: true, level: true } });
  return rows.filter((row) => required !== "FULL" || row.level === "FULL").map((row) => row.groupId);
}

async function assignedIds(kind: "site" | "group", required?: AccessLevel): Promise<string[] | null> {
  if (!(await assignmentsApply())) return null;
  if (kind === "site") {
    if (!(await hasPermission("sites.read")) && !(await hasPermission("uplines.read"))) return [];
    return (await rawAssignedIds("site", required)) ?? [];
  }
  if (!(await hasPermission("upline_groups.read")) && !(await hasPermission("uplines.read"))) return [];
  return (await rawAssignedIds("group", required)) ?? [];
}

/** Groups a site may be created under: company FULL access, plus (for Employees) a FULL assignment, even if Can access upline groups is off. */
export async function parentGroupsForSiteCreate(): Promise<{ id: string; name: string; companyId: string | null }[]> {
  const companyIds = await fullAccessCompanyIds();
  const assigned = await rawAssignedIds("group", "FULL");
  if (companyIds !== null && companyIds.length === 0) return [];
  if (assigned !== null && assigned.length === 0) return [];
  return db.uplineGroup.findMany({
    where: { companyId: companyIds === null ? { not: null } : { in: companyIds }, ...(assigned !== null ? { id: { in: assigned } } : {}) },
    select: { id: true, name: true, companyId: true },
    orderBy: { name: "asc" },
  });
}

export const assignedSiteIds = (required?: AccessLevel) => assignedIds("site", required);
export const assignedGroupIds = (required?: AccessLevel) => assignedIds("group", required);

/** Prisma where for sites the signed-in user may see: company scope AND (for Employees) an assignment. */
export async function visibleSiteWhere(): Promise<Prisma.SiteWhereInput> {
  const companyIds = await accessibleCompanyIds();
  const assigned = await assignedSiteIds();
  const base = siteAccessWhere(companyIds);
  if (assigned === null) return base;
  return { AND: [base, { id: { in: assigned } }] };
}

export async function visibleGroupWhere(): Promise<Prisma.UplineGroupWhereInput> {
  const companyIds = await accessibleCompanyIds();
  const assigned = await assignedGroupIds();
  const base = groupAccessWhere(companyIds);
  if (assigned === null) return base;
  return { AND: [base, { id: { in: assigned } }] };
}

export async function canAccessSites(): Promise<boolean> {
  return (await hasPermission("sites.read")) || (!(await assignmentsApply()) && (await hasPermission("uplines.read")));
}

export async function canAccessGroups(): Promise<boolean> {
  return (await hasPermission("upline_groups.read")) || (!(await assignmentsApply()) && (await hasPermission("uplines.read")));
}

export async function canSeeSite(siteId: string): Promise<boolean> {
  if (!(await canAccessSites())) return false;
  const found = await db.site.findFirst({ where: { id: siteId, ...(await visibleSiteWhere()) }, select: { id: true } });
  return Boolean(found);
}

export async function canSeeGroup(groupId: string): Promise<boolean> {
  if (!(await canAccessGroups())) return false;
  const found = await db.uplineGroup.findFirst({ where: { id: groupId, ...(await visibleGroupWhere()) }, select: { id: true } });
  return Boolean(found);
}

export async function assertSiteVisible(siteId: string) {
  if (!(await canSeeSite(siteId))) forbidden();
}

export async function assertGroupVisible(groupId: string) {
  if (!(await canSeeGroup(groupId))) forbidden();
}

export async function canWriteSite(siteId: string): Promise<boolean> {
  if (!(await hasPermission("sites.update")) && !(await hasPermission("uplines.update"))) return false;
  if (!(await canSeeSite(siteId))) return false;
  const assigned = await assignedSiteIds("FULL");
  return assigned === null || assigned.includes(siteId);
}

export async function canWriteGroup(groupId: string): Promise<boolean> {
  if (!(await hasPermission("upline_groups.update")) && !(await hasPermission("uplines.update"))) return false;
  if (!(await canSeeGroup(groupId))) return false;
  const assigned = await assignedGroupIds("FULL");
  return assigned === null || assigned.includes(groupId);
}

export async function assertSiteWrite(siteId: string) {
  if (!(await canWriteSite(siteId))) forbidden();
}

export async function assertGroupWrite(groupId: string) {
  if (!(await canWriteGroup(groupId))) forbidden();
}

/** Creating a site inside a group: Employees need a FULL assignment on that group (and Can access sites + Can create sites). Does not require Can access upline groups. */
export async function assertCanCreateSiteInGroup(groupId: string) {
  await requirePermission("sites.create");
  if (!(await hasPermission("sites.read")) && (await assignmentsApply())) forbidden();
  const group = await db.uplineGroup.findUnique({ where: { id: groupId }, select: { id: true, companyId: true } });
  if (!group?.companyId) forbidden();
  await requireGroupAccess(group.companyId, "FULL");
  const assigned = await rawAssignedIds("group", "FULL");
  if (assigned !== null && !assigned.includes(groupId)) forbidden();
}

export async function grantCreatorSiteAccess(userId: string, siteId: string) {
  if (!(await assignmentsApply())) return;
  await db.userSiteAccess.upsert({ where: { userId_siteId: { userId, siteId } }, create: { userId, siteId, level: "FULL" }, update: { level: "FULL" } });
}

export async function grantCreatorGroupAccess(userId: string, groupId: string) {
  if (!(await assignmentsApply())) return;
  await db.userUplineGroupAccess.upsert({ where: { userId_groupId: { userId, groupId } }, create: { userId, groupId, level: "FULL" }, update: { level: "FULL" } });
}

/** Sites / groups an editor may assign to someone else: ones they can see, with the highest level they may grant (FULL if they can write, else READ). */
export async function assignableSites(): Promise<{ id: string; name: string; max: AccessLevel }[]> {
  const where = await visibleSiteWhere();
  const sites = await db.site.findMany({ where, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const full = await assignedSiteIds("FULL");
  return sites.map((site) => ({ id: site.id, name: site.name, max: full === null || full.includes(site.id) ? "FULL" as const : "READ" as const }));
}

export async function assignableGroups(): Promise<{ id: string; name: string; max: AccessLevel }[]> {
  const where = await visibleGroupWhere();
  const groups = await db.uplineGroup.findMany({ where, select: { id: true, name: true }, orderBy: { name: "asc" } });
  const full = await assignedGroupIds("FULL");
  return groups.map((group) => ({ id: group.id, name: group.name, max: full === null || full.includes(group.id) ? "FULL" as const : "READ" as const }));
}

/**
 * For a privileged editor (Admin / SuperAdmin / Manager), max is FULL on every site/group they can see.
 * For an Employee editor, they cannot grant a higher level than they hold, and cannot assign what they cannot see.
 */
export function assignmentEscalationError(
  requested: Record<string, AccessLevel>,
  allowed: { id: string; max: AccessLevel }[],
): string | null {
  const maxById = new Map(allowed.map((item) => [item.id, item.max]));
  for (const [id, level] of Object.entries(requested)) {
    const max = maxById.get(id);
    if (!max) return "You can only assign sites or groups you can access.";
    if (level === "FULL" && max !== "FULL") return "You cannot grant Full access to a site or group you only have Read-only access to.";
  }
  return null;
}

export { requireAnyPermission, assignmentsFromForm };

/** Replace every assignment row for one user. Never touches the site / group records themselves. */
export async function replaceUserAssignments(userId: string, sites: Record<string, AssignmentLevel>, groups: Record<string, AssignmentLevel>) {
  await db.$transaction([
    db.userSiteAccess.deleteMany({ where: { userId } }),
    db.userSiteAccess.createMany({ data: Object.entries(sites).map(([siteId, level]) => ({ userId, siteId, level })) }),
    db.userUplineGroupAccess.deleteMany({ where: { userId } }),
    db.userUplineGroupAccess.createMany({ data: Object.entries(groups).map(([groupId, level]) => ({ userId, groupId, level })) }),
  ]);
}

/** Validate a form's assignment payload against what the editor may grant. */
export async function assignmentsFromFormChecked(formData: FormData): Promise<{ error: string } | { sites: Record<string, AssignmentLevel>; groups: Record<string, AssignmentLevel> }> {
  const sites = assignmentsFromForm(formData, "siteAssignments");
  const groups = assignmentsFromForm(formData, "groupAssignments");
  const [allowedSites, allowedGroups] = await Promise.all([assignableSites(), assignableGroups()]);
  const error = assignmentEscalationError(sites, allowedSites) ?? assignmentEscalationError(groups, allowedGroups);
  if (error) return { error };
  return { sites, groups };
}
