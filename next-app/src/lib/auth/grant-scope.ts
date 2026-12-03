import "server-only";

import { db } from "@/lib/db";
import { CAPABILITY_KEYS, type GrantSet } from "./company-grants";
import { CAPABILITY_KEYS as PARTNER_KEYS, type GrantSet as PartnerGrantSet } from "./partner-grants";
import { levelBeyond, toggleKeysBeyond } from "./grant-subset";
import { hasCompanyCapability } from "./permissions";
import { partnerCapabilities, visiblePartnerWhere } from "./partner-access";
import { isSuperAdmin } from "./user-guards";
import { requireSession } from "./session";

type Level = "READ" | "FULL";
type CompanyRow = { companyId: string; grants: GrantSet; level: Level };
type PartnerRow = { ownerId: string; grants: PartnerGrantSet; level: Level };

const NOT_HELD = "You can only give access that you hold yourself.";

/** Companies the signed-in user holds a grant row on (non-SuperAdmin). `null` = every company (SuperAdmin). */
export async function actorCompanyScope(): Promise<string[] | null> {
  const session = await requireSession();
  if (isSuperAdmin(session.user)) return null;
  return (await db.companyAccess.findMany({ where: { userId: session.userId, company: { deletedAt: null } }, select: { companyId: true } })).map((row) => row.companyId);
}

/** Partners the signed-in user may see (and so may share). `null` = every partner (SuperAdmin). */
export async function actorPartnerScope(): Promise<string[] | null> {
  const session = await requireSession();
  if (isSuperAdmin(session.user)) return null;
  return (await db.owner.findMany({ where: { ...(await visiblePartnerWhere()) }, select: { id: true } })).map((row) => row.id);
}

/**
 * Server-side guard for create/update user: a non-SuperAdmin may only hand out companies and partners they hold themselves, only the toggles they
 * hold on each, and FULL only where they hold FULL. Toggles the target already has (`existing*`) don't count as newly granted.
 * Returns an error message, or null when the request is within the actor's own access.
 */
export async function grantEscalationError(input: { companyRows: CompanyRow[]; partnerRows: PartnerRow[]; existingCompanies?: { companyId: string; grants: GrantSet; level: Level }[]; existingPartners?: { ownerId: string; grants: PartnerGrantSet; level: Level }[] }): Promise<string | null> {
  const session = await requireSession();
  if (isSuperAdmin(session.user)) return null;
  const actorRows = new Map((await db.companyAccess.findMany({ where: { userId: session.userId, company: { deletedAt: null } }, select: { companyId: true, level: true } })).map((row) => [row.companyId, row.level as Level]));
  for (const row of input.companyRows) {
    const actorLevel = actorRows.get(row.companyId);
    const existing = input.existingCompanies?.find((item) => item.companyId === row.companyId);
    if (!actorLevel) return NOT_HELD;
    const held = Object.fromEntries(await Promise.all(CAPABILITY_KEYS.map(async (key) => [key, await hasCompanyCapability(row.companyId, key)] as const))) as GrantSet;
    if (toggleKeysBeyond(CAPABILITY_KEYS, row.grants, existing?.grants, held).length || levelBeyond(row.level, actorLevel, existing?.level)) return NOT_HELD;
  }
  for (const row of input.partnerRows) {
    const existing = input.existingPartners?.find((item) => item.ownerId === row.ownerId);
    const held = await partnerCapabilities(row.ownerId);
    if (!PARTNER_KEYS.some((key) => held[key])) return NOT_HELD;
    if (toggleKeysBeyond(PARTNER_KEYS, row.grants, existing?.grants, held).length) return NOT_HELD;
  }
  return null;
}
