import "server-only";

import { Prisma } from "@prisma/client";

import { db } from "@/lib/db";
import { CREATE_RIGHT_KEYS } from "./create-rights";
import { ceilingFromPermissions as partnerCeilingFrom, fullCeiling as partnerFullCeiling, parsePartnerGrantsPayload, partnerAccessHiddenFor, partnerGrantsManageable, type GrantSet as PartnerGrantSet } from "./partner-grants";
import { ceilingFromPermissions, fullCeiling, fullGrants, levelFor, parseCompanyGrantsPayload, readOnlyGrants, type GrantSet } from "./company-grants";

/** What the chosen role may ever do: per-company toggles can never go above it (Employee never gets delete, etc.). */
export async function roleCeiling(roleId: string, roleKey: string): Promise<GrantSet> {
  if (roleKey === "superadmin") return fullCeiling();
  const rows = await db.rolePermission.findMany({ where: { roleId }, select: { permission: { select: { key: true } } } });
  return ceilingFromPermissions(rows.map((row) => row.permission.key));
}

/**
 * Company grant rows from a users form: the per-company matrix (`companyGrants` JSON), or the older company checkboxes + one access level.
 * Always clamped to the role ceiling, and an action without its view is dropped (normalizeGrants). Shared by the Add / Edit user forms and
 * the user detail page's access tabs, so every path enforces exactly the same rules.
 */
export function companyGrantRows(formData: FormData, ceiling: GrantSet) {
  const payload = formData.get("companyGrants");
  const rows = payload !== null
    ? parseCompanyGrantsPayload(String(payload), ceiling)
    : [...new Set(formData.getAll("companyIds").map(String))].map((companyId) => {
        const grants = formData.get("accessLevel") === "READ" ? readOnlyGrants(ceiling) : fullGrants(ceiling);
        return { companyId, grants, level: levelFor(grants, ceiling) };
      });
  return rows.map((row) => ({ companyId: row.companyId, level: row.level, grants: row.grants, permissions: row.grants as unknown as Prisma.InputJsonValue }));
}

/** The chosen role's ceiling for the per-partner toggles (same rule as companies). */
async function partnerRoleCeiling(roleId: string, roleKey: string): Promise<PartnerGrantSet> {
  if (roleKey === "superadmin") return partnerFullCeiling();
  const rows = await db.rolePermission.findMany({ where: { roleId }, select: { permission: { select: { key: true } } } });
  return partnerCeilingFrom(rows.map((row) => row.permission.key));
}

export type PartnerRowInput = { ownerId: string; level: "READ" | "FULL"; grants: PartnerGrantSet; permissions: Prisma.InputJsonValue };

/**
 * Per-partner grants (owner_access) from the form's `partnerGrants` JSON, clamped to the target role's ceiling. Only an Admin or SuperAdmin
 * editor may manage them, and only for an Admin target (a SuperAdmin target needs none: partner rows are ignored). For any other target role
 * (Employee, Manager, any custom / extra role) a request that carries partner rows is refused, including on a role change; existing rows of
 * those roles are never touched or deleted, and are ignored by enforcement.
 */
export async function partnerGrantRows(formData: FormData, actorRoleKeys: string[], roleId: string, roleKey: string): Promise<{ error?: string; rows: PartnerRowInput[]; replace: boolean }> {
  if (!formData.has("partnerGrants")) return { rows: [], replace: false };
  const raw = String(formData.get("partnerGrants") ?? "{}");
  let attempted: unknown;
  try { attempted = JSON.parse(raw); } catch { attempted = {}; }
  const attemptedIds = attempted && typeof attempted === "object" && !Array.isArray(attempted)
    ? Object.keys(attempted as object).filter((id) => /^[0-9a-f-]{36}$/i.test(id))
    : [];
  const rows = parsePartnerGrantsPayload(raw, await partnerRoleCeiling(roleId, roleKey));
  if (roleKey === "superadmin") return { rows: [], replace: false };
  if (!partnerGrantsManageable(actorRoleKeys, [roleKey])) {
    if (!attemptedIds.length) return { rows: [], replace: false };
    return { error: partnerAccessHiddenFor([roleKey]) ? "Partner access can't be given to this role: only Admins have per-partner access." : "Only an Admin or SuperAdmin can manage partner access.", rows: [], replace: false };
  }
  const existing = new Set((await db.owner.findMany({ where: { id: { in: rows.map((row) => row.ownerId) } }, select: { id: true } })).map((row) => row.id));
  return { rows: rows.filter((row) => existing.has(row.ownerId)).map((row) => ({ ownerId: row.ownerId, level: row.level, grants: row.grants, permissions: row.grants as unknown as Prisma.InputJsonValue })), replace: true };
}


/** The create rights (companies / sites / upline groups) the target's ROLE already holds: all for SuperAdmin; never stored as a personal toggle. */
export async function roleCreateHolds(roleId: string, roleKey: string): Promise<Set<string>> {
  const keys = [...CREATE_RIGHT_KEYS, "users.read"];
  if (roleKey === "superadmin") return new Set(keys);
  const rows = await db.rolePermission.findMany({ where: { roleId, permission: { key: { in: keys } } }, select: { permission: { select: { key: true } } } });
  return new Set(rows.map((row) => row.permission.key));
}
