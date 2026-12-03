/**
 * Effective access of ANOTHER user, computed with the same rules the server enforces for the signed-in user (pure; used by the user detail
 * page tabs and its tests):
 *   - role permission: SuperAdmin = everything; else a personal override (GRANT / DENY) wins; else the role's permission set (= hasPermission).
 *   - company capability: role permission AND the company grant row's toggle (= hasCompanyCapability); no row = nothing.
 *   - expenses list: role expenses.read + Entries view, or role expenses.delete + the Expense delete toggle (= the expenses pages).
 *   - partner capability: company-derived (= partner-access legacy rules): view / Send WhatsApp need the partner to be visible, writes need
 *     FULL access to one of its companies (or having created it), each also capped by the role permission. For Admin users it is the UNION of
 *     that and their per-partner grant (owner_access row), toggle by toggle; Employee / Manager ignore owner_access rows.
 */
import { CAPABILITY_KEYS, CAPABILITY_PERMISSION, ceilingFromPermissions, fullCeiling, grantsOfRow, presetOf, type CapabilityKey, type GrantSet } from "./company-grants";
import { CAPABILITY_KEYS as PARTNER_KEYS, CAPABILITY_PERMISSION as PARTNER_PERMISSION, grantsOfRow as partnerGrantsOfRow, hasAnyGrant as partnerHasAnyGrant, presetOf as partnerPresetOf, type GrantSet as PartnerGrantSet } from "./partner-grants";

export type PermissionOverride = { key: string; effect: "GRANT" | "DENY" };
export type HasPermission = (key: string) => boolean;

export function permissionChecker(isSuperAdmin: boolean, rolePermissionKeys: Iterable<string>, overrides: readonly PermissionOverride[] = []): HasPermission {
  const held = new Set(rolePermissionKeys);
  const byKey = new Map(overrides.map((item) => [item.key, item.effect]));
  return (key) => {
    if (isSuperAdmin) return true;
    const override = byKey.get(key);
    if (override) return override === "GRANT";
    return held.has(key);
  };
}

/** The role ceiling (role permissions only, no overrides), as the users form shows it. */
export function roleCeilingOf(isSuperAdmin: boolean, rolePermissionKeys: Iterable<string>): GrantSet {
  return isSuperAdmin ? fullCeiling() : ceilingFromPermissions(rolePermissionKeys);
}

export type AccessLevelLabel = "All (SuperAdmin)" | "None" | "Read only" | "Full access" | "Custom";

export interface EffectiveCompanyAccess { level: AccessLevelLabel; stored: GrantSet; effective: GrantSet; expensesView: boolean }

const noGrants = (): GrantSet => Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])) as GrantSet;

export function effectiveCompanyAccess(row: { level: "READ" | "FULL"; permissions: unknown } | null | undefined, has: HasPermission, isSuperAdmin: boolean, roleCeiling: GrantSet): EffectiveCompanyAccess {
  if (isSuperAdmin) return { level: "All (SuperAdmin)", stored: fullCeiling(), effective: fullCeiling(), expensesView: true };
  if (!row) return { level: "None", stored: noGrants(), effective: noGrants(), expensesView: false };
  const stored = grantsOfRow(row);
  const effective = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, stored[key] && has(CAPABILITY_PERMISSION[key])])) as GrantSet;
  const preset = presetOf(stored, roleCeiling);
  const level: AccessLevelLabel = row.level === "FULL" ? "Full access" : preset === "READ_ONLY" ? "Read only" : preset === "FULL" ? "Full access" : preset === "NONE" ? "None" : "Custom";
  const expensesView = (has("expenses.read") && effective.entries_view) || (has("expenses.delete") && effective.expenses_delete);
  return { level, stored, effective, expensesView };
}

export function effectivePartnerAccess(isSuperAdmin: boolean, has: HasPermission, visible: boolean, write: boolean): PartnerGrantSet {
  return Object.fromEntries(PARTNER_KEYS.map((key) => [key, isSuperAdmin || (has(PARTNER_PERMISSION[key]) && (key.endsWith("_view") || key === "reports_send" ? visible : write))])) as PartnerGrantSet;
}

export type PartnerSource = "none" | "company" | "grant" | "both";
export interface EffectivePartnerAccess { effective: PartnerGrantSet; fromCompany: PartnerGrantSet; fromGrant: PartnerGrantSet; source: PartnerSource; level: "All (SuperAdmin)" | "None" | "Read only" | "Full access" | "Custom" }

/**
 * Union effective partner access of one user on one partner, with where it comes from. `useGrant` is false for roles that ignore per-partner
 * grants (Employee, Manager, everything but Admin): then only the company-derived part counts. Mirrors partnerCapabilities().
 */
export function effectivePartnerAccessUnion(isSuperAdmin: boolean, has: HasPermission, visibility: { visible: boolean; write: boolean }, grantRow: { level: "READ" | "FULL"; permissions: unknown } | null | undefined, useGrant: boolean, partnerCeiling: PartnerGrantSet): EffectivePartnerAccess {
  if (isSuperAdmin) {
    const all = Object.fromEntries(PARTNER_KEYS.map((key) => [key, true])) as PartnerGrantSet;
    return { effective: all, fromCompany: all, fromGrant: all, source: "company", level: "All (SuperAdmin)" };
  }
  const off = Object.fromEntries(PARTNER_KEYS.map((key) => [key, false])) as PartnerGrantSet;
  const stored = useGrant && grantRow ? partnerGrantsOfRow(grantRow) : off;
  const fromCompany = { ...off }; const fromGrant = { ...off }; const effective = { ...off };
  for (const key of PARTNER_KEYS) {
    const roleAllows = has(PARTNER_PERMISSION[key]);
    fromCompany[key] = roleAllows && (key.endsWith("_view") || key === "reports_send" ? visibility.visible : visibility.write);
    fromGrant[key] = roleAllows && stored[key];
    effective[key] = fromCompany[key] || fromGrant[key];
  }
  const company = PARTNER_KEYS.some((key) => fromCompany[key]);
  const grant = PARTNER_KEYS.some((key) => fromGrant[key]);
  const source: PartnerSource = company && grant ? "both" : company ? "company" : grant ? "grant" : "none";
  const preset = partnerHasAnyGrant(effective) ? partnerPresetOf(effective, partnerCeiling) : "NONE";
  return { effective, fromCompany, fromGrant, source, level: preset === "NONE" ? "None" : preset === "READ_ONLY" ? "Read only" : preset === "FULL" ? "Full access" : "Custom" };
}

/** WhatsApp report send on one company: role Send WhatsApp reports + the grant's Send WhatsApp + Entries view (= the send actions). */
export function canSendCompanyWhatsApp(access: EffectiveCompanyAccess, has: HasPermission): boolean {
  return has("reports.whatsapp") && access.effective.reports_send && access.effective.entries_view;
}

export type { CapabilityKey };
