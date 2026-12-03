/**
 * Module-level page permissions, checked in the authenticated layout BEFORE the page streams, so opening a forbidden page directly answers
 * a real HTTP 403 (the (app)/loading.tsx boundary otherwise makes page-level forbidden() reply 200 with the error in the body).
 * Pure so it is unit tested; each page still enforces its own checks (this only mirrors the page's first requirePermission).
 * An entry with several keys means "any one of them".
 */
const MODULE_PERMISSIONS: Record<string, readonly string[]> = {
  dashboard: ["dashboard.read"],
  companies: ["companies.read"],
  agents: ["agents.read"],
  ledger: ["ledger.read"],
  identifiers: ["identifiers.read"],
  settlements: ["settlements.read"],
  expenses: ["expenses.read", "expenses.delete"],
  reports: ["reports.read"],
  whatsapp: ["whatsapp.read"],
  users: ["users.read", "users.create", "users.update"],
  owners: ["owners.read"],
  "upline-groups": ["uplines.read", "upline_groups.read", "upline_groups.create"],
  sites: ["uplines.read", "sites.read", "sites.create"],
  audit: ["audit.read"],
  settings: ["settings.read"],
  database: ["database.read"],
};

/** The permission keys (any one suffices) the page at this path needs, or null for paths without a module guard. */
export function pagePermissionsFor(pathname: string | null | undefined): readonly string[] | null {
  if (!pathname) return null;
  const parts = pathname.split("?")[0].split("/").filter(Boolean);
  const segment = parts[0];
  // The sites / upline-groups LISTS also open for a user who only holds the create right (to reach "Add site" / "Add group"); their detail pages stay view-only.
  if (parts.length > 1 && segment === "sites") return ["uplines.read", "sites.read"];
  if (parts.length > 1 && segment === "upline-groups") return ["uplines.read", "upline_groups.read"];
  return segment && Object.hasOwn(MODULE_PERMISSIONS, segment) ? MODULE_PERMISSIONS[segment] : null;
}

/** True when the held permissions open the page at this path (always true for unguarded paths). */
export function mayOpenPage(pathname: string | null | undefined, held: readonly string[]): boolean {
  const needed = pagePermissionsFor(pathname);
  return !needed || needed.some((key) => held.includes(key));
}
