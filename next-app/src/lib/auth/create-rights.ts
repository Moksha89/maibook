/**
 * Per-user right toggles (pure: no server imports; safe in client components and tests).
 *
 * Storage = the existing personal permission overrides: a toggle that is ON is a GRANT override on the matching permission key. OFF = no GRANT override.
 * SuperAdmin / Admin / Manager already hold these through their role, so for them the toggles show "included in the role" and are not stored
 * (their behaviour is exactly what it was before). Employee (and any custom role without the permission): default OFF.
 *
 * Create sites / upline groups requires the matching access toggle (a create GRANT is dropped if access is off).
 * "Can create employees" / "Can manage employees" also GRANT users.read when either is on, so the Users page can open.
 */
export const ACCESS_RIGHTS = [
  { key: "sites.read", label: "Can access sites", short: "sites", hint: "See sites in the menu, lists and IDs. Without this, sites are hidden completely." },
  { key: "upline_groups.read", label: "Can access upline groups", short: "upline groups", hint: "See upline groups in the menu and lists. Without this, groups are hidden completely." },
] as const;

export const CREATE_RIGHTS = [
  { key: "companies.create", label: "Can create companies", short: "companies", hint: "Add company. The creator gets Full access to the company they create." },
  { key: "sites.create", label: "Can create sites", short: "sites", hint: "Add site. Needs Can access sites, plus a Full assignment on the upline group the site goes into." },
  { key: "upline_groups.create", label: "Can create upline groups", short: "upline groups", hint: "Add group. Needs Can access upline groups, plus Full access on the company the group belongs to." },
  { key: "users.create", label: "Can create employees", short: "employees", hint: "Add other Employee users only. Cannot create Managers or Admins, and cannot hand out rights you do not hold." },
] as const;

export const MANAGE_RIGHTS = [
  { key: "companies.update", label: "Can manage companies", short: "companies", hint: "Edit or deactivate companies you have access to. Never permanently deletes a company." },
  { key: "sites.update", label: "Can manage sites", short: "sites", hint: "Edit sites you have a Full assignment on. Needs Can access sites. Never permanently deletes a site." },
  { key: "upline_groups.update", label: "Can manage upline groups", short: "upline groups", hint: "Edit groups you have a Full assignment on. Needs Can access upline groups. Never permanently deletes a group." },
  { key: "users.update", label: "Can manage employees", short: "employees", hint: "Edit or deactivate other Employee users only. Cannot change Managers or Admins, and cannot hand out rights you do not hold." },
] as const;

export const USER_RIGHTS = [...ACCESS_RIGHTS, ...CREATE_RIGHTS, ...MANAGE_RIGHTS] as const;

export type UserRightKey = (typeof USER_RIGHTS)[number]["key"];
export type CreateRightKey = UserRightKey;
export const USER_RIGHT_KEYS: readonly UserRightKey[] = USER_RIGHTS.map((item) => item.key);
export const CREATE_RIGHT_KEYS: readonly UserRightKey[] = USER_RIGHT_KEYS;

/** Create / manage of sites or groups is only stored (and only takes effect) when the matching access right is also on. */
export const ACCESS_REQUIRED_BY: Partial<Record<UserRightKey, UserRightKey>> = {
  "sites.create": "sites.read",
  "sites.update": "sites.read",
  "upline_groups.create": "upline_groups.read",
  "upline_groups.update": "upline_groups.read",
};

/** Opening /users also needs users.read, which is stored whenever either employee create or manage is on. */
const USERS_READ = "users.read";
const USERS_PAGE_KEYS: readonly UserRightKey[] = ["users.create", "users.update"];

export function isCreateRightKey(value: string): value is UserRightKey { return (USER_RIGHT_KEYS as readonly string[]).includes(value); }
export const isUserRightKey = isCreateRightKey;

function tickSet(formData: FormData): Set<UserRightKey> {
  const values = [...formData.getAll("createRights"), ...formData.getAll("userRights")].map(String);
  return new Set(values.filter(isUserRightKey));
}

/** Apply the "create requires access" rule: a create/manage tick without the matching access tick is dropped. */
export function withAccessRequired(desired: ReadonlySet<string>): Set<UserRightKey> {
  const next = new Set<UserRightKey>();
  for (const key of USER_RIGHT_KEYS) {
    if (!desired.has(key)) continue;
    const need = ACCESS_REQUIRED_BY[key];
    if (need && !desired.has(need)) continue;
    next.add(key);
  }
  return next;
}

/** The keys a form submitted as ticked (valid ones only). Access-required dropping happens in applyCreateRights / newlyGrantedCreateRights. */
export function createRightsFromForm(formData: FormData): Set<UserRightKey> {
  return tickSet(formData);
}

export type KeyOverride = { key: string; effect: "GRANT" | "DENY" };

export function grantedCreateRights(overrides: readonly KeyOverride[]): Set<UserRightKey> {
  return new Set(overrides.filter((item) => item.effect === "GRANT" && isUserRightKey(item.key)).map((item) => item.key as UserRightKey));
}

export type CreateRightState = "role" | "grant" | "off";

export function createRightState(key: UserRightKey, roleHolds: boolean, overrides: readonly KeyOverride[], isSuperAdmin = false): CreateRightState {
  if (isSuperAdmin) return "role";
  const override = overrides.find((item) => item.key === key);
  if (override) return override.effect === "GRANT" ? (roleHolds ? "role" : "grant") : "off";
  return roleHolds ? "role" : "off";
}

function usersReadWanted(desired: ReadonlySet<string>, roleHolds: ReadonlySet<string>): boolean {
  return USERS_PAGE_KEYS.some((key) => (desired.has(key) || roleHolds.has(key)));
}

/**
 * New override rows after saving the toggles. Same rules as before, now for every user-right key.
 * users.read is added when create/manage employees is on (and the role lacks users.read), and dropped when both are off.
 * A create/manage tick without the matching access tick is not stored (withAccessRequired).
 */
export function applyCreateRights(current: readonly KeyOverride[], desired: ReadonlySet<UserRightKey>, roleHolds: ReadonlySet<string>, previous: readonly KeyOverride[] = current): KeyOverride[] {
  const wanted = withAccessRequired(desired);
  const next = current.filter((item) => !isUserRightKey(item.key) && item.key !== USERS_READ);
  for (const key of USER_RIGHT_KEYS) {
    const now = current.find((item) => item.key === key);
    if (wanted.has(key)) { if (!roleHolds.has(key)) next.push({ key, effect: "GRANT" }); continue; }
    const hadGrant = previous.some((item) => item.key === key && item.effect === "GRANT");
    // A tick dropped because the matching access box is off should not wipe an existing GRANT (the editor is carrying it through).
    if (desired.has(key) && hadGrant) {
      if (!roleHolds.has(key)) {
        const keepGrant = now ?? previous.find((item) => item.key === key && item.effect === "GRANT");
        if (keepGrant) next.push(keepGrant);
      }
      continue;
    }
    const keep = now ?? previous.find((item) => item.key === key && item.effect === "DENY");
    if (!keep) continue;
    if (hadGrant && keep.effect === "GRANT") continue;
    next.push(keep);
  }
  const hadUsersRead = previous.some((item) => item.key === USERS_READ && item.effect === "GRANT");
  const nowUsersRead = current.find((item) => item.key === USERS_READ);
  if (usersReadWanted(wanted, roleHolds)) {
    if (!roleHolds.has(USERS_READ)) next.push({ key: USERS_READ, effect: "GRANT" });
  } else if (nowUsersRead && nowUsersRead.effect !== "GRANT") {
    next.push(nowUsersRead);
  } else if (!hadUsersRead && nowUsersRead) {
    next.push(nowUsersRead);
  }
  // If we had granted users.read only as a companion and both employee toggles are off, it is dropped (not pushed).
  return next;
}

export function newlyGrantedCreateRights(desired: ReadonlySet<UserRightKey>, roleHolds: ReadonlySet<string>, previous: readonly KeyOverride[]): UserRightKey[] {
  // Check the ticks the editor actually sent, before access-required dropping, so a right they do not hold is refused rather than silently ignored.
  return USER_RIGHT_KEYS.filter((key) => desired.has(key) && !roleHolds.has(key) && !previous.some((item) => item.key === key && item.effect === "GRANT"));
}

export function createIsScoped(roleHolds: boolean, isSuperAdmin: boolean): boolean { return !isSuperAdmin && !roleHolds; }

export type AssignmentLevel = "READ" | "FULL";

/** `{ id: "READ" | "FULL" }` from a JSON field (`siteAssignments` / `groupAssignments`). Invalid ids / levels are dropped. */
export function assignmentsFromForm(formData: FormData, field: "siteAssignments" | "groupAssignments"): Record<string, AssignmentLevel> {
  const raw = formData.get(field);
  if (raw == null || raw === "") return {};
  try {
    const parsed = JSON.parse(String(raw)) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result: Record<string, AssignmentLevel> = {};
    for (const [id, level] of Object.entries(parsed as Record<string, unknown>)) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) continue;
      if (level === "READ" || level === "FULL") result[id] = level;
    }
    return result;
  } catch {
    return {};
  }
}

/** True when the form carried the assignment grids (so a missing field means "clear", not "leave alone"). */
export function assignmentsPresent(formData: FormData): boolean {
  return formData.has("assignmentsPresent");
}
