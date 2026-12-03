/**
 * Per-partner access grants (owners / business partners), the partner twin of company-grants.ts (pure, no server imports, safe in client
 * components and tests).
 *
 * A user's owner_access row says WHICH partners they can see (row present = visible) and WHAT they may do there:
 *   - `level` READ/FULL is the coarse switch (FULL only when every toggle the role allows is on).
 *   - `permissions` is an optional JSON object of the eight granular toggles below. NULL = "derive from level".
 * A toggle never exceeds the user's ROLE (the role's permission set is the ceiling) and an action toggle needs its view toggle.
 * Per-partner grants apply to ADMIN users only (and are managed only by an Admin / SuperAdmin); for Admins they are unioned with the company-derived
 * partner access. Employee / Manager / other roles never use them (stale rows are ignored, never deleted); SuperAdmin needs none.
 */

export const GRANT_RESOURCES = ["profile", "entries", "reports"] as const;
export type GrantResource = (typeof GRANT_RESOURCES)[number];

/** Actions per resource: the partner profile (companies tab, shares, edit/assign), partner entries (payments + transfers), reports (download / WhatsApp). */
export type GrantAction = "view" | "create" | "edit" | "delete" | "send";
export const GRANT_ACTIONS: Record<GrantResource, readonly GrantAction[]> = {
  profile: ["view", "edit"],
  entries: ["view", "create", "edit", "delete"],
  reports: ["view", "send"],
};

export const CAPABILITY_KEYS = [
  "profile_view", "profile_edit",
  "entries_view", "entries_create", "entries_edit", "entries_delete",
  "reports_view", "reports_send",
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];
export type GrantSet = Record<CapabilityKey, boolean>;

export const RESOURCE_LABEL: Record<GrantResource, string> = { profile: "Partner", entries: "Entries", reports: "Reports" };

export const CAPABILITY_LABELS: Record<CapabilityKey, string> = {
  profile_view: "View companies & shares", profile_edit: "Edit details / assign",
  entries_view: "View", entries_create: "Create (incl. transfer)", entries_edit: "Edit", entries_delete: "Delete",
  reports_view: "View / download", reports_send: "Send WhatsApp",
};

/** The role-level permission that must ALSO be held for each capability (the role ceiling). */
export const CAPABILITY_PERMISSION: Record<CapabilityKey, string> = {
  profile_view: "owners.read", profile_edit: "owners.update",
  // Entry delete is an entry-level soft delete, so it follows the role's entry-delete permission (ledger.delete), never owners.delete (removing the partner).
  entries_view: "owners.read", entries_create: "owners.update", entries_edit: "owners.update", entries_delete: "ledger.delete",
  reports_view: "reports.read", reports_send: "reports.whatsapp",
};

export function capabilityResource(key: CapabilityKey): GrantResource { return key.split("_")[0] as GrantResource; }
export function capabilityViewKey(key: CapabilityKey): CapabilityKey { return `${capabilityResource(key)}_view` as CapabilityKey; }
export function isCapabilityKey(value: string): value is CapabilityKey { return (CAPABILITY_KEYS as readonly string[]).includes(value); }

const none = (): GrantSet => Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])) as GrantSet;

export function ceilingFromPermissions(permissionKeys: Iterable<string>): GrantSet {
  const held = new Set(permissionKeys);
  const result = none();
  for (const key of CAPABILITY_KEYS) result[key] = held.has(CAPABILITY_PERMISSION[key]);
  return result;
}

export function fullCeiling(): GrantSet { return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, true])) as GrantSet; }

export function readOnlyGrants(ceiling: GrantSet = fullCeiling()): GrantSet {
  const result = none();
  for (const key of CAPABILITY_KEYS) result[key] = key.endsWith("_view") && ceiling[key];
  return result;
}

export function fullGrants(ceiling: GrantSet = fullCeiling()): GrantSet { return { ...ceiling }; }

export function normalizeGrants(input: unknown, ceiling: GrantSet = fullCeiling()): GrantSet {
  const source = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const result = none();
  for (const key of CAPABILITY_KEYS) result[key] = source[key] === true && ceiling[key];
  for (const key of CAPABILITY_KEYS) if (result[key] && !result[capabilityViewKey(key)]) result[key] = false;
  return result;
}

export function hasAnyGrant(grants: GrantSet): boolean { return CAPABILITY_KEYS.some((key) => grants[key]); }

export type GrantPreset = "NONE" | "READ_ONLY" | "FULL" | "CUSTOM";
function same(a: GrantSet, b: GrantSet) { return CAPABILITY_KEYS.every((key) => a[key] === b[key]); }

export function presetOf(grants: GrantSet, ceiling: GrantSet = fullCeiling()): GrantPreset {
  // Compare what the role can actually use: a FULL row stores every toggle, the role ceiling trims it (e.g. Employee never generates).
  const usable = normalizeGrants(grants, ceiling);
  if (!hasAnyGrant(usable)) return "NONE";
  if (same(usable, readOnlyGrants(ceiling))) return "READ_ONLY";
  if (same(usable, fullGrants(ceiling))) return "FULL";
  return "CUSTOM";
}

export function grantsForPreset(preset: Exclude<GrantPreset, "CUSTOM">, ceiling: GrantSet = fullCeiling()): GrantSet {
  return preset === "NONE" ? none() : preset === "READ_ONLY" ? readOnlyGrants(ceiling) : fullGrants(ceiling);
}

export function levelFor(grants: GrantSet, ceiling: GrantSet = fullCeiling()): "READ" | "FULL" {
  return presetOf(grants, ceiling) === "FULL" ? "FULL" : "READ";
}

/** Effective toggles for a stored row. NULL permissions = derive from the level (READ → read only, FULL → everything; the role check still clamps). */
export function grantsOfRow(row: { level: "READ" | "FULL"; permissions: unknown }): GrantSet {
  if (row.level === "FULL") return fullGrants();
  if (row.permissions && typeof row.permissions === "object") return normalizeGrants(row.permissions);
  return readOnlyGrants();
}

/** Parses the users form payload: `{ [ownerId]: { entries_view: true, ... } }`. Partners whose toggles all end up off are dropped (None = no row). */
export function parsePartnerGrantsPayload(raw: unknown, ceiling: GrantSet): { ownerId: string; grants: GrantSet; level: "READ" | "FULL" }[] {
  let value: unknown = raw;
  if (typeof raw === "string") { try { value = JSON.parse(raw); } catch { return []; } }
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const rows: { ownerId: string; grants: GrantSet; level: "READ" | "FULL" }[] = [];
  for (const [ownerId, toggles] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[0-9a-f-]{36}$/i.test(ownerId)) continue;
    const grants = normalizeGrants(toggles, ceiling);
    if (!hasAnyGrant(grants)) continue;
    rows.push({ ownerId, grants, level: levelFor(grants, ceiling) });
  }
  return rows;
}

/**
 * Roles whose per-partner grants (owner_access rows) are honoured: Admin only. An Admin's partner access is the UNION of the company-derived
 * rules and their direct grants, capped by the role. SuperAdmin sees everything. Employee / Manager never get per-partner grants (3 Dec 2026,
 * owner decision): their partner access is company-derived only, the forms/tabs hide it, the server refuses it, and any owner_access rows they
 * still have are ignored (kept, never deleted).
 */
export function partnerGrantsApply(roleKeys: readonly string[]): boolean {
  return roleKeys.includes("admin") && !roleKeys.includes("superadmin");
}

/**
 * Roles that must never be shown or given partner-access assignments: everything except SuperAdmin and Admin (Employee, Manager and any
 * custom / extra role that is ever added).
 */
export function partnerAccessHiddenFor(roleKeys: readonly string[]): boolean {
  return !roleKeys.includes("superadmin") && !roleKeys.includes("admin");
}

/** Admin or SuperAdmin: the only roles that may see or manage partner access screens. */
export function isAdminOrAbove(roleKeys: readonly string[]): boolean {
  return roleKeys.includes("superadmin") || roleKeys.includes("admin");
}

/** The Partner access tab / partner WhatsApp rows are shown only when BOTH the editor and the target user are Admin or SuperAdmin. */
export function partnerTabVisible(editorRoleKeys: readonly string[], targetRoleKeys: readonly string[]): boolean {
  return isAdminOrAbove(editorRoleKeys) && isAdminOrAbove(targetRoleKeys);
}

/**
 * Per-partner grants can be edited (Add / Edit user forms, detail page tab) only when the editor is Admin or SuperAdmin AND the target user is
 * an Admin (a SuperAdmin target already sees every partner, so there is nothing to grant). Everything else is refused by the server.
 */
export function partnerGrantsManageable(editorRoleKeys: readonly string[], targetRoleKeys: readonly string[]): boolean {
  return isAdminOrAbove(editorRoleKeys) && partnerGrantsApply(targetRoleKeys);
}
