import type { Metadata } from "next";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { StatusBadge } from "@/components/ui/status-badge";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { CREATE_RIGHT_KEYS } from "@/lib/auth/create-rights";
import { assignableGroups, assignableSites } from "@/lib/auth/site-group-access";
import { db } from "@/lib/db";
import { changeUserStatusAction, revokeUserSessionsAction } from "./actions";
import { FormModal } from "@/components/ui/form-modal";
import { EditUserForm } from "./edit-user-form";
import { UserForm } from "./user-form";
import { stamp } from "@/lib/format";
import { pageRows } from "@/lib/paging";
import { requireSession } from "@/lib/auth/session";
import { canAssignRole, canManageUser, isAdmin, isEmployeeOnly, isSuperAdmin } from "@/lib/auth/user-guards";
import { actorCompanyScope, actorPartnerScope } from "@/lib/auth/grant-scope";
import { ceilingFromPermissions, fullCeiling, grantsOfRow, presetOf } from "@/lib/auth/company-grants";
import { ceilingFromPermissions as partnerCeilingFrom, fullCeiling as partnerFullCeiling, grantsOfRow as partnerGrantsOfRow } from "@/lib/auth/partner-grants";

export const metadata: Metadata = { title: "Users" };

export default async function UsersPage({ searchParams }: { searchParams: Promise<{ page?: string }> }) {
  const { page } = await searchParams;
  await requirePermission("users.read");
  const [canCreate, canUpdate, canRevoke, allRoles, allCompanies, allUsers, permissions, allPartners] = await Promise.all([
    hasPermission("users.create"),
    hasPermission("users.update"),
    hasPermission("users.revoke_sessions"),
    db.role.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, key: true, permissions: { select: { permission: { select: { key: true } } } } } }),
    db.company.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.user.findMany({ include: { permissionOverrides: { include: { permission: { select: { module: true } } } }, roles: { include: { role: true } }, companyAccess: { include: { company: { select: { name: true } } } }, ownerAccess: { include: { owner: { select: { name: true } } } }, sessions: { where: { revokedAt: null, expiresAt: { gt: new Date() } }, select: { id: true } }, devices: { where: { revokedAt: null }, select: { id: true } } }, orderBy: { displayName: "asc" } }),
    db.permission.findMany({ select: { module: true }, orderBy: { module: "asc" } }),
    db.owner.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  const modules = [...new Set(permissions.map((permission) => permission.module))];
  // Non-SuperAdmins never see the SuperAdmin role as an option, nor actions on SuperAdmin rows (the server actions enforce the same rules).
  const actorSession = await requireSession();
  const actorUserId = actorSession.userId;
  const actorIsSuperAdmin = isSuperAdmin(actorSession.user);
  const editorRoleKeys = actorSession.user.roles.map(({ role }) => role.key);
  // A non-SuperAdmin only sees (and can hand out) the companies and partners they hold themselves; access a user has elsewhere stays hidden and untouched.
  const [companyScope, partnerScope] = await Promise.all([actorCompanyScope(), actorPartnerScope()]);
  const companies = companyScope ? allCompanies.filter((company) => companyScope.includes(company.id)) : allCompanies;
  const partners = partnerScope ? allPartners.filter((partner) => partnerScope.includes(partner.id)) : allPartners;
  const users = allUsers.map((user) => ({ ...user, companyAccess: companyScope ? user.companyAccess.filter((access) => companyScope.includes(access.companyId)) : user.companyAccess, ownerAccess: partnerScope ? user.ownerAccess.filter((access) => partnerScope.includes(access.ownerId)) : user.ownerAccess }));
  // Each role carries its ceiling: the per-company toggles in the form can never go above what the role itself allows.
  const ceilingByRole = new Map(allRoles.map((role) => [role.id, role.key === "superadmin" ? fullCeiling() : ceilingFromPermissions(role.permissions.map((item) => item.permission.key))]));
  const roleOptions = allRoles.map(({ id, name, key, permissions: rolePermissions }) => ({ id, name, key, createHeld: key === "superadmin" ? [...CREATE_RIGHT_KEYS] : CREATE_RIGHT_KEYS.filter((right) => rolePermissions.some((item) => item.permission.key === right)), ceiling: key === "superadmin" ? fullCeiling() : ceilingFromPermissions(rolePermissions.map((item) => item.permission.key)), partnerCeiling: key === "superadmin" ? partnerFullCeiling() : partnerCeilingFrom(rolePermissions.map((item) => item.permission.key)) }));
  // Create rights the person using the form holds themselves (they can only switch those on for someone else).
  const editorCreateHolds = (await Promise.all(CREATE_RIGHT_KEYS.map(async (right) => (await hasPermission(right)) ? right : null))).filter((right): right is NonNullable<typeof right> => right !== null);
  const [assignableSiteRows, assignableGroupRows] = await Promise.all([assignableSites(), assignableGroups()]);
  const actorIsEmployee = isEmployeeOnly(actorSession.user);
  const rolesFor = (currentRoleKey?: string) => roleOptions.filter((role) => canAssignRole(actorIsSuperAdmin, role.key, currentRoleKey, actorIsEmployee));
  const roles = rolesFor();
  const pagedUsers = pageRows(users, page);
  return <><PageHeader title="Users" />{canCreate ? <UserForm roles={roles} companies={companies} partners={partners} editorRoleKeys={editorRoleKeys} editorCreateHolds={editorCreateHolds} assignableSites={assignableSiteRows} assignableGroups={assignableGroupRows} /> : null}<section className="mt-3 overflow-hidden rounded-lg border bg-white"><div className="border-b px-3 py-2"><h2 className="text-sm font-bold">User directory</h2></div><div className="overflow-x-auto"><table className="w-full min-w-[1270px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">User</th><th className="px-3 py-2">Role</th><th className="px-3 py-2">Company access</th><th className="px-3 py-2">Partner access</th><th className="px-3 py-2">Sessions</th><th className="px-3 py-2">Devices</th><th className="px-3 py-2">Last login</th><th className="px-3 py-2">Status</th><th className="sticky right-0 bg-[#fff4d7] px-3 py-2">Actions</th></tr></thead><tbody>{pagedUsers.rows.map((user) => { const manageable = canManageUser(actorIsSuperAdmin, isSuperAdmin(user), isAdmin(user), user.id === actorUserId); return <tr key={user.id} className="border-t hover:bg-[#fafbfc]"><td className="px-3 py-2"><div className="font-semibold"><Link prefetch={false} className="text-[#8a6012] hover:underline" href={`/users/${user.id}`}>{user.displayName}</Link></div><div className="text-[11px] text-[#647386]">{user.username}{user.email ? ` · ${user.email}` : ""}</div></td><td className="px-3 py-2">{user.roles.map(({ role }) => role.name).join(", ") || "-"}</td><td className="max-w-[280px] px-3 py-2">{user.companyAccess.map((access) => `${access.company.name} (${presetOf(grantsOfRow(access), ceilingByRole.get(user.roles[0]?.roleId ?? "") ?? fullCeiling()).replace("_", " ").toLowerCase()})`).join(", ") || (isSuperAdmin(user) ? "All companies" : "No companies")}</td><td className="max-w-[220px] px-3 py-2">{isSuperAdmin(user) ? "All partners" : isAdmin(user) ? `Via companies${user.ownerAccess.length ? ` + ${user.ownerAccess.length} direct` : ""}` : "-"}</td><td className="px-3 py-2 font-mono">{user.sessions.length}</td><td className="px-3 py-2 font-mono">{user.devices.length}/{user.maxDevices}</td><td className="px-3 py-2">{stamp(user.lastLoginAt) || "Never"}</td><td className="px-3 py-2"><StatusBadge tone={user.status === "ACTIVE" ? "success" : "neutral"}>{user.status}</StatusBadge></td><td className="sticky right-0 bg-white px-3 py-2"><div className="flex gap-1">{canUpdate && manageable ? <FormModal compact size="xl" trigger="Edit" title={`Edit ${user.displayName}`}><EditUserForm modules={modules} roles={rolesFor(user.roles[0]?.role.key)} companies={companies} partners={partners} editorRoleKeys={editorRoleKeys} user={{ id: user.id, displayName: user.displayName, username: user.username, email: user.email, phone: user.phone, roleId: user.roles[0]?.roleId ?? "", maxDevices: user.maxDevices, expiresAt: user.expiresAt ? user.expiresAt.toISOString().slice(0, 10) : "", otpEnabled: user.otpEnabled, grants: Object.fromEntries(user.companyAccess.map((access) => [access.companyId, grantsOfRow(access)])), partnerGrants: Object.fromEntries(user.ownerAccess.map((access) => [access.ownerId, partnerGrantsOfRow(access)])), overrides: Object.fromEntries(modules.flatMap((module) => { const items = user.permissionOverrides.filter((override) => override.permission.module === module); return items.length && items.every((item) => item.effect === items[0].effect) ? [[module, items[0].effect]] : []; })) }} /></FormModal> : null}{canUpdate && manageable ? <form autoComplete="off" action={changeUserStatusAction}><input type="hidden" name="userId" value={user.id} /><input type="hidden" name="status" value={user.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE"} /><Button type="submit" size="xs" iconOnly variant="secondary">{user.status === "ACTIVE" ? "Suspend" : "Activate"}</Button></form> : null}{canRevoke && manageable ? <form autoComplete="off" action={revokeUserSessionsAction}><input type="hidden" name="userId" value={user.id} /><Button type="submit" size="xs" iconOnly variant="secondary">Revoke sessions</Button></form> : null}</div></td></tr>; })}</tbody></table></div><Pagination pathname="/users" page={pagedUsers.current} pages={pagedUsers.pages} total={pagedUsers.total} /></section></>;
}
