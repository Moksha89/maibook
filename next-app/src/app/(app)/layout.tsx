import { forbidden, redirect } from "next/navigation";
import { headers } from "next/headers";
import { connection } from "next/server";

import { AppShell } from "@/components/layout/app-shell";
import { getSession } from "@/lib/auth/session";
import { companyIdsWithCapability, requireCompanyAccess, requireCompanyCapability } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { getBranding } from "@/lib/services/branding";
import { mayOpenPage } from "@/lib/auth/route-guards";

export default async function AuthenticatedLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const session = await getSession();
  if (!session) redirect("/login");
  const roles = session.user.roles.map(({ role }) => role);
  const primaryRole = roles.find((role) => role.key === "superadmin") ?? roles[0];
  const isSuperAdmin = primaryRole?.key === "superadmin";
  const permissions = isSuperAdmin ? (await db.permission.findMany({ select: { key: true } })).map(({ key }) => key) : (await db.permission.findMany({ where: { roles: { some: { roleId: { in: session.user.roles.map(({ roleId }) => roleId) } } } }, select: { key: true } })).map(({ key }) => key);
  for (const override of session.user.permissionOverrides) { const index = permissions.indexOf(override.permission.key); if (override.effect === "GRANT" && index === -1) permissions.push(override.permission.key); if (override.effect === "DENY" && index !== -1) permissions.splice(index, 1); }
  const heldPermissions = [...permissions];
  // Employees never see Owners / Partners (role-level rule). Strip the keys so the menu and the layout 403 both hide the feature.
  const hideOwners = !roles.some((role) => role.key === "superadmin" || role.key === "admin");
  if (hideOwners) {
    for (const list of [permissions, heldPermissions]) {
      for (let i = list.length - 1; i >= 0; i--) if (list[i]!.startsWith("owners.")) list.splice(i, 1);
    }
  }
  // Per-company grants: hide a section from the menu when no company grants the matching view toggle (the pages and actions enforce it too).
  if (!isSuperAdmin) {
    for (const [capability, key] of [["entries_view", "ledger.read"], ["settlements_view", "settlements.read"], ["reports_view", "reports.read"]] as const) {
      const ids = await companyIdsWithCapability(capability);
      const index = permissions.indexOf(key);
      if (ids !== null && ids.length === 0 && index !== -1) permissions.splice(index, 1);
    }
  }

  // Opening a page the role has no permission for answers a real 403 here, before the page streams (a page-level forbidden() would reply 200).
  const pathname = (await headers()).get("x-pathname");
  if (!mayOpenPage(pathname, heldPermissions)) forbidden();
  // Same for a company the user has no grant on (/companies/<id>, and /expenses/<id> needs the Entries view toggle there).
  const companyRoute = /^\/(companies|expenses)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i.exec(pathname ?? "");
  if (companyRoute && !isSuperAdmin) {
    if (companyRoute[1] === "companies") await requireCompanyAccess(companyRoute[2], "READ");
    else await requireCompanyCapability(companyRoute[2], heldPermissions.includes("expenses.read") ? "entries_view" : "expenses_delete");
  }

  // Expenses menu entry ("expenses.view" is a menu-only key): the read permission, or delete alone; needs a company whose grant allows viewing entries.
  if (permissions.includes("expenses.read") || permissions.includes("expenses.delete")) {
    const ids = isSuperAdmin ? null : await companyIdsWithCapability(permissions.includes("expenses.read") ? "entries_view" : "expenses_delete");
    if (ids === null || ids.length > 0) permissions.push("expenses.view");
  }

  const branding = await getBranding();

  return <AppShell brand={branding.title} displayName={session.user.displayName} roleName={primaryRole?.name ?? "User"} isSuperAdmin={isSuperAdmin} permissions={permissions}>{children}</AppShell>;
}
