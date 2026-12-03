import "server-only";

import { cache } from "react";
import { forbidden } from "next/navigation";

import { db } from "@/lib/db";
import { accessibleCompanyIds, hasPermission } from "./permissions";
import { CAPABILITY_KEYS, CAPABILITY_PERMISSION, grantsOfRow, partnerGrantsApply, type CapabilityKey, type GrantSet } from "./partner-grants";
import { requireSession } from "./session";

/**
 * Who may see / act on an owner or business partner (server side; the UI only hides what this refuses anyway).
 *   - SuperAdmin: everything.
 *   - Admin ("union"): the company-derived rules (created it, or it is linked / a shareholder in one of their companies; writes need FULL
 *     there) OR their direct per-partner grant (owner_access row), toggle by toggle.
 *   - Employee, Manager, and any other non-Admin role ("none"): Owners / Partners are completely hidden, even with company access
 *     or a personal owners.* override (3 Dec 2026; Managers included after the owner's 6:44 PM message).
 * Every capability ALSO needs the matching role permission (CAPABILITY_PERMISSION), so a grant can never exceed the role.
 */
export type PartnerAccessMode = "all" | "legacy" | "union" | "none";

export async function partnerAccessMode(): Promise<PartnerAccessMode> {
  const session = await requireSession();
  const keys = session.user.roles.map(({ role }) => role.key);
  if (keys.includes("superadmin")) return "all";
  if (keys.includes("admin")) return partnerGrantsApply(keys) ? "union" : "legacy";
  return "none";
}

/** 403 unless the signed-in user may use the Owners / Partners feature at all (Employees and Managers are always refused). */
export async function requirePartnerFeature() {
  if ((await partnerAccessMode()) === "none") forbidden();
}

const noneSet = (): GrantSet => Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])) as GrantSet;

/** Admin (legacy) partner visibility + write access, exactly as before partner grants existed. */
async function legacyAccess(ownerId: string): Promise<{ visible: boolean; write: boolean }> {
  const session = await requireSession();
  const owner = await db.owner.findUnique({ where: { id: ownerId }, select: { createdById: true, normalizedName: true, companyLinks: { select: { companyId: true } } } });
  if (!owner) return { visible: false, write: false };
  if (owner.createdById === session.userId) return { visible: true, write: true };
  const ids = new Set(owner.companyLinks.map((link) => link.companyId));
  for (const row of await db.shareholder.findMany({ where: { deletedAt: null, normalizedName: owner.normalizedName }, select: { companyId: true } })) ids.add(row.companyId);
  const accessible = new Set((await accessibleCompanyIds()) ?? []);
  const rows = ids.size ? await db.companyAccess.findMany({ where: { userId: session.userId, companyId: { in: [...ids] }, company: { deletedAt: null } }, select: { level: true } }) : [];
  const history = await db.ownerShareHistory.findFirst({ where: { ownerId, companyId: { in: [...accessible] } }, select: { ownerId: true } });
  return { visible: rows.length > 0 || Boolean(history), write: rows.some((row) => row.level === "FULL") };
}

/** Every capability the signed-in user holds on one partner (role ceiling AND grant). One call per page render. */
export const partnerCapabilities = cache(async function partnerCapabilities(ownerId: string): Promise<GrantSet> {
  const mode = await partnerAccessMode();
  const result = noneSet();
  if (mode === "none") return result;
  if (mode === "all") { for (const key of CAPABILITY_KEYS) result[key] = true; return result; }
  const roleAllows = Object.fromEntries(await Promise.all(CAPABILITY_KEYS.map(async (key) => [key, await hasPermission(CAPABILITY_PERMISSION[key])] as const))) as GrantSet;
  const { visible, write } = await legacyAccess(ownerId);
  let granted: GrantSet = noneSet();
  if (mode === "union") {
    const session = await requireSession();
    const row = await db.ownerAccess.findUnique({ where: { userId_ownerId: { userId: session.userId, ownerId } }, select: { level: true, permissions: true } });
    if (row) granted = grantsOfRow(row);
  }
  for (const key of CAPABILITY_KEYS) result[key] = roleAllows[key] && (granted[key] || (key.endsWith("_view") || key === "reports_send" ? visible : write));
  return result;
});

/** True when the user can open the partner at all (any capability). */
export async function canSeePartner(ownerId: string) {
  const caps = await partnerCapabilities(ownerId);
  return CAPABILITY_KEYS.some((key) => caps[key]);
}

export async function hasPartnerCapability(ownerId: string, capability: CapabilityKey) {
  return (await partnerCapabilities(ownerId))[capability];
}

/** 403 unless every listed capability is held on that partner. */
export async function requirePartnerCapabilities(ownerId: string, ...capabilities: CapabilityKey[]) {
  const caps = await partnerCapabilities(ownerId);
  for (const capability of capabilities) if (!caps[capability]) forbidden();
}

/** Prisma `OwnerWhereInput` for the partners list / pickers: the partners the signed-in user can see (company-derived, plus direct grants for Admins). */
export async function visiblePartnerWhere() {
  const mode = await partnerAccessMode();
  if (mode === "none") return { id: { in: [] } };
  if (mode === "all") return {};
  const session = await requireSession();
  const access = { userAccess: { some: { userId: session.userId } } };
  const names = (await db.shareholder.findMany({ where: { deletedAt: null, company: { deletedAt: null, ...access } }, distinct: ["normalizedName"], select: { normalizedName: true } })).map((row) => row.normalizedName);
  const derived = [{ createdById: session.userId }, { companyLinks: { some: { company: access } } }, { normalizedName: { in: names } }];
  return { OR: mode === "union" ? [...derived, { userAccess: { some: { userId: session.userId } } }] : derived };
}

/** A partner created by an Admin is theirs through the company-derived rule (createdById), so no grant row is needed. Kept for callers. */
export async function grantCreatorPartnerAccess(_ownerId: string) { /* no-op */ }

/**
 * The company-derived partner visibility of ANOTHER user (same rules as legacyAccess, in bulk) for the user detail page: visible = they
 * created it, or it is linked / a shareholder in one of their companies, or it has share history in one; write = created it, or FULL access
 * to one of its linked / shareholder companies. owner_access rows play no part.
 */
export async function partnerVisibilityForUser(userId: string, ownerIds: string[]): Promise<Map<string, { visible: boolean; write: boolean }>> {
  const result = new Map<string, { visible: boolean; write: boolean }>();
  if (!ownerIds.length) return result;
  const [rows, owners] = await Promise.all([
    db.companyAccess.findMany({ where: { userId, company: { deletedAt: null } }, select: { companyId: true, level: true } }),
    db.owner.findMany({ where: { id: { in: ownerIds } }, select: { id: true, createdById: true, normalizedName: true, companyLinks: { select: { companyId: true } } } }),
  ]);
  const level = new Map(rows.map((row) => [row.companyId, row.level]));
  const [shareholders, histories] = await Promise.all([
    db.shareholder.findMany({ where: { deletedAt: null, normalizedName: { in: [...new Set(owners.map((owner) => owner.normalizedName))] } }, select: { normalizedName: true, companyId: true } }),
    level.size ? db.ownerShareHistory.findMany({ where: { ownerId: { in: ownerIds }, companyId: { in: [...level.keys()] } }, select: { ownerId: true } }) : Promise.resolve([]),
  ]);
  const withHistory = new Set(histories.map((row) => row.ownerId));
  for (const owner of owners) {
    if (owner.createdById === userId) { result.set(owner.id, { visible: true, write: true }); continue; }
    const ids = new Set([...owner.companyLinks.map((link) => link.companyId), ...shareholders.filter((row) => row.normalizedName === owner.normalizedName).map((row) => row.companyId)]);
    const held = [...ids].filter((id) => level.has(id));
    result.set(owner.id, { visible: held.length > 0 || withHistory.has(owner.id), write: held.some((id) => level.get(id) === "FULL") });
  }
  return result;
}
