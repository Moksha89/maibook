/**
 * Per-company access grants (pure, no server imports, safe in client components and tests).
 *
 * A user's company_access row says WHICH companies they can see (row present = visible) and WHAT they may do there:
 *   - `level` READ/FULL is the coarse switch used by every pre-existing write check (agents, IDs, company setup, owners, expenses, sites ...).
 *   - `permissions` is an optional JSON object of the granular toggles below (entries / settlements / reports, plus the record rights for expenses, agents, IDs and company edit). NULL = "derive from level" (every pre-existing row keeps working).
 * A granular toggle can never exceed the user's ROLE: the role's permission set is the ceiling (Employee can never delete, no role below
 * Admin can open settings), and every server check asks both "does the role allow it" and "does the company grant allow it".
 */

export const GRANT_RESOURCES = ["entries", "settlements", "reports", "expenses", "agents", "identifiers", "company"] as const;
export type GrantResource = (typeof GRANT_RESOURCES)[number];

/**
 * Actions that exist per resource. Reports have no edit/delete action in Maibook (reports are generated, viewed, downloaded and sent), so none
 * is offered; "send" is the WhatsApp report send (agent / company / delivery sends), capped by the role's "Send WhatsApp reports" toggle.
 * Entry deletes (entries_delete, settlements_delete = reverse) are entry-level soft deletes only; no grant ever allows deleting a record.
 */
export type GrantAction = "view" | "create" | "edit" | "delete" | "send";
export const GRANT_ACTIONS: Record<GrantResource, readonly GrantAction[]> = {
  entries: ["view", "create", "edit", "delete"],
  settlements: ["view", "create", "edit", "delete"],
  reports: ["view", "create", "send"],
  // Record rights inside one company. They have no view of their own: like every action they need Entries view (see capabilityViewKey).
  expenses: ["create", "edit", "delete"],
  agents: ["create", "edit"],
  identifiers: ["create", "edit"],
  company: ["edit"],
};

export const CAPABILITY_KEYS = [
  "entries_view", "entries_create", "entries_edit", "entries_delete",
  "settlements_view", "settlements_create", "settlements_edit", "settlements_delete",
  "reports_view", "reports_create", "reports_send",
  "expenses_create", "expenses_edit", "expenses_delete",
  "agents_create", "agents_edit",
  "identifiers_create", "identifiers_edit",
  "company_edit",
] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];
export type GrantSet = Record<CapabilityKey, boolean>;

export const CAPABILITY_LABELS: Record<CapabilityKey, string> = {
  entries_view: "View", entries_create: "Create", entries_edit: "Edit", entries_delete: "Delete",
  settlements_view: "View", settlements_create: "Post (incl. bulk)", settlements_edit: "Edit remark", settlements_delete: "Reverse",
  reports_view: "View / download", reports_create: "Generate", reports_send: "Send WhatsApp",
  expenses_create: "Create", expenses_edit: "Edit", expenses_delete: "Delete",
  agents_create: "Create", agents_edit: "Edit / assign / deactivate",
  identifiers_create: "Create", identifiers_edit: "Edit / assign / deactivate",
  company_edit: "Edit company",
};

/** The role-level permission that must ALSO be held for each capability (the role ceiling). */
export const CAPABILITY_PERMISSION: Record<CapabilityKey, string> = {
  entries_view: "ledger.read", entries_create: "ledger.create", entries_edit: "ledger.update", entries_delete: "ledger.delete",
  settlements_view: "settlements.read", settlements_create: "settlements.create", settlements_edit: "settlements.create", settlements_delete: "settlements.reverse",
  reports_view: "reports.read", reports_create: "reports.generate", reports_send: "reports.whatsapp",
  expenses_create: "expenses.create", expenses_edit: "expenses.update", expenses_delete: "expenses.delete",
  agents_create: "agents.create", agents_edit: "agents.update",
  identifiers_create: "identifiers.create", identifiers_edit: "identifiers.update",
  company_edit: "companies.update",
};

export function capabilityResource(key: CapabilityKey): GrantResource { return key.split("_")[0] as GrantResource; }
/** The view toggle an action needs: its own resource's view, or Entries view for the record rights (expenses, agents, IDs, company edit). */
export function capabilityViewKey(key: CapabilityKey): CapabilityKey {
  const resource = capabilityResource(key);
  return (resource === "entries" || resource === "settlements" || resource === "reports" ? `${resource}_view` : "entries_view") as CapabilityKey;
}
export function isCapabilityKey(value: string): value is CapabilityKey { return (CAPABILITY_KEYS as readonly string[]).includes(value); }

const none = (): GrantSet => Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])) as GrantSet;

/** What a role may ever do, from the permission keys the role holds. */
export function ceilingFromPermissions(permissionKeys: Iterable<string>): GrantSet {
  const held = new Set(permissionKeys);
  const result = none();
  for (const key of CAPABILITY_KEYS) result[key] = held.has(CAPABILITY_PERMISSION[key]);
  return result;
}

export function fullCeiling(): GrantSet { return Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, true])) as GrantSet; }

/** Read Only preset: every *_view on, every action off (clamped to the ceiling). */
export function readOnlyGrants(ceiling: GrantSet = fullCeiling()): GrantSet {
  const result = none();
  for (const key of CAPABILITY_KEYS) result[key] = key.endsWith("_view") && ceiling[key];
  return result;
}

/** Full Access preset: everything the role allows. */
export function fullGrants(ceiling: GrantSet = fullCeiling()): GrantSet { return { ...ceiling }; }

/**
 * Cleans a grant set: unknown keys dropped, anything above the role ceiling switched off, and an action without its view switched off
 * (an action toggle requires its resource's view toggle).
 */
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

/** Name shown by the selector for a grant set under a role ceiling. */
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

/** The coarse level stored beside the toggles: FULL only for the Full Access preset (every toggle the role allows is on). Anything narrower stays READ for the pre-existing write checks. */
export function levelFor(grants: GrantSet, ceiling: GrantSet = fullCeiling()): "READ" | "FULL" {
  return presetOf(grants, ceiling) === "FULL" ? "FULL" : "READ";
}

/**
 * Effective toggles for a stored row. FULL is only ever stored for the Full Access preset, so it always means "everything the role allows"
 * (toggles added later, like Send WhatsApp or entry delete, are on for Full rows; the role check still clamps). NULL permissions on a READ
 * row = read only. A row saved before "Send WhatsApp" existed keeps its old meaning: sending followed "Generate / send" (reports_create).
 */
export function grantsOfRow(row: { level: "READ" | "FULL"; permissions: unknown }): GrantSet {
  if (row.level === "FULL") return fullGrants();
  if (row.permissions && typeof row.permissions === "object") {
    const stored = row.permissions as Record<string, unknown>;
    // Rows saved before the record toggles existed: expense deletes used to follow Entries delete.
    const withLegacy = { ...stored, ...(!("expenses_delete" in stored) && stored.entries_delete === true ? { expenses_delete: true } : {}) };
    return normalizeGrants(!("reports_send" in stored) && stored.reports_create === true ? { ...withLegacy, reports_send: true } : withLegacy);
  }
  return readOnlyGrants();
}

/** Parses the users form payload: `{ [companyId]: { entries_view: true, ... } }`. Companies whose toggles all end up off are dropped (None = no row). */
export function parseCompanyGrantsPayload(raw: unknown, ceiling: GrantSet): { companyId: string; grants: GrantSet; level: "READ" | "FULL" }[] {
  let value: unknown = raw;
  if (typeof raw === "string") { try { value = JSON.parse(raw); } catch { return []; } }
  if (!value || typeof value !== "object" || Array.isArray(value)) return [];
  const rows: { companyId: string; grants: GrantSet; level: "READ" | "FULL" }[] = [];
  for (const [companyId, toggles] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[0-9a-f-]{36}$/i.test(companyId)) continue;
    const grants = normalizeGrants(toggles, ceiling);
    if (!hasAnyGrant(grants)) continue;
    rows.push({ companyId, grants, level: levelFor(grants, ceiling) });
  }
  return rows;
}
