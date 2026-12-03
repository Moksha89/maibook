import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { Button, LinkButton } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { StatusBadge } from "@/components/ui/status-badge";
import { ArrowLeft } from "lucide-react";
import { hasPermission, requirePermission } from "@/lib/auth/permissions";
import { CREATE_RIGHT_KEYS, CREATE_RIGHTS, createRightState, grantedCreateRights, isCreateRightKey } from "@/lib/auth/create-rights";
import { assignableGroups, assignableSites } from "@/lib/auth/site-group-access";
import { requireSession } from "@/lib/auth/session";
import { canAssignRole, canManageUser, isAdmin, isEmployeeOnly, isManager, isSuperAdmin } from "@/lib/auth/user-guards";
import { actorCompanyScope, actorPartnerScope } from "@/lib/auth/grant-scope";
import { ceilingFromPermissions, fullCeiling, grantsOfRow } from "@/lib/auth/company-grants";
import { ceilingFromPermissions as partnerCeilingFrom, fullCeiling as partnerFullCeiling, partnerGrantsApply, partnerGrantsManageable, partnerTabVisible, grantsOfRow as partnerGrantsOfRow, CAPABILITY_KEYS as PARTNER_KEYS, CAPABILITY_LABELS as PARTNER_LABELS, RESOURCE_LABEL as PARTNER_RESOURCE, capabilityResource as partnerResource } from "@/lib/auth/partner-grants";
import { CAPABILITY_KEYS, CAPABILITY_LABELS, CAPABILITY_PERMISSION, capabilityResource, type CapabilityKey } from "@/lib/auth/company-grants";
import { canSendCompanyWhatsApp, effectiveCompanyAccess, effectivePartnerAccessUnion, permissionChecker, roleCeilingOf } from "@/lib/auth/effective-access";
import { partnerVisibilityForUser } from "@/lib/auth/partner-access";
import { DEVICE_LIMIT_SETTING_KEY, isDeviceLimitEnabled } from "@/lib/auth/device-limit";
import { Tabs } from "@/components/ui/tabs";
import { hasCompanyCapability } from "@/lib/auth/permissions";
import { AssignmentsEditor, CompanyAccessEditor, CreateRightsEditor, GrantKeysEditor, LimitsEditor, PartnerAccessEditor } from "./access-editors";
import { grantsOfRow as companyGrantsOfRow } from "@/lib/auth/company-grants";
import { db } from "@/lib/db";
import { stamp } from "@/lib/format";

import { EditUserForm } from "../edit-user-form";
import { changeUserStatusFromDetailAction, revokeUserDeviceAction, revokeUserSessionsFromDetailAction } from "./actions";
import { auditActionLabel, browserOsFromUserAgent, deviceLabel, locationFromIp, sessionStatus, shortFingerprint } from "./device-display";

export const metadata: Metadata = { title: "User" };

const th = "px-3 py-2";
const thead = "bg-[#fff4d7] text-[#59400f]";

const RESOURCE_LABEL: Record<string, string> = { entries: "Entries", settlements: "Settlements", reports: "Reports", expenses: "Expenses", agents: "Agents", identifiers: "IDs", company: "Company" };
const capLabel = (key: CapabilityKey) => `${RESOURCE_LABEL[capabilityResource(key)]} ${CAPABILITY_LABELS[key].toLowerCase()}`;
const ACCESS_TABS = [["company", "Company access"], ["partner", "Partner access"], ["agents", "Agent access"], ["ids", "ID access"], ["ledger", "Ledger & expenses"], ["whatsapp", "WhatsApp"], ["devices", "Devices & security"], ["other", "Other access"]] as const;
type AccessTab = (typeof ACCESS_TABS)[number][0];

function roleLabel0(roles: { role: { name: string } }[]) { return roles.map(({ role }) => role.name).join(", "); }

function OnOff({ on }: { on: boolean }) {
  return <span className={`inline-block min-w-8 rounded px-1.5 py-0.5 text-center text-[11px] font-bold ${on ? "bg-[#e6f6ec] text-[#16794b]" : "bg-[#f1f3f5] text-[#8a96a3]"}`}>{on ? "On" : "Off"}</span>;
}

type MatrixRow = { key: string; name: string; level?: string; values: boolean[]; muted?: boolean };
function AccessMatrix({ title, note, nameHeader, columns, rows, showLevel = false, empty }: { title: string; note?: string; nameHeader: string; columns: string[]; rows: MatrixRow[]; showLevel?: boolean; empty: string }) {
  return (
    <section className="mb-3 overflow-hidden rounded-lg border bg-white">
      <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">{title}</h2>{note ? <p className="mt-0.5 text-[11px] text-[#647386]">{note}</p> : null}</div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className={thead}><tr><th className={th}>{nameHeader}</th>{showLevel ? <th className={th}>Level</th> : null}{columns.map((column) => <th key={column} className={`${th} whitespace-nowrap text-center`}>{column}</th>)}</tr></thead>
          <tbody>{rows.map((row) => <tr key={row.key} className={`border-t ${row.muted ? "bg-[#fafbfc] text-[#647386]" : "hover:bg-[#fafbfc]"}`}><td className="whitespace-nowrap px-3 py-2 font-semibold">{row.name}</td>{showLevel ? <td className="whitespace-nowrap px-3 py-2">{row.level ?? ""}</td> : null}{row.values.map((value, index) => <td key={columns[index]} className="px-3 py-2 text-center"><OnOff on={value} /></td>)}</tr>)}</tbody>
        </table>
      </div>
      {!rows.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">{empty}</p> : null}
    </section>
  );
}

export default async function UserDetailPage({ params, searchParams }: { params: Promise<{ userId: string }>; searchParams: Promise<{ tab?: string }> }) {
  await requirePermission("users.read");
  const session = await requireSession();
  const { userId } = await params;
  const requestedTab = (await searchParams).tab;
  if (!z.string().uuid().safeParse(userId).success) notFound();

  const user = await db.user.findFirst({
    where: { id: userId, deletedAt: null },
    include: {
      roles: { include: { role: true } },
      permissionOverrides: { include: { permission: { select: { module: true, key: true } } } },
      siteAccess: { select: { siteId: true, level: true, site: { select: { name: true } } } },
      uplineGroupAccess: { select: { groupId: true, level: true, group: { select: { name: true } } } },
      companyAccess: { include: { company: { select: { name: true } } } },
      devices: { orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { lastSeenAt: "desc" }] },
      sessions: { include: { device: { select: { id: true, name: true, fingerprint: true } } }, orderBy: { createdAt: "desc" }, take: 200 },
    },
  });
  if (!user) notFound();

  // Partner rows are loaded separately so a mid-migration missing owner_access table does not 500 this page.
  let ownerAccess: { ownerId: string; owner: { name: string }; level: "READ" | "FULL"; permissions: unknown }[] = [];
  let partners: { id: string; name: string }[] = [];
  try {
    const [accessRows, ownerRows] = await Promise.all([
      db.ownerAccess.findMany({ where: { userId }, include: { owner: { select: { name: true } } } }),
      db.owner.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
    ]);
    ownerAccess = accessRows;
    partners = ownerRows;
  } catch (error) {
    const missingTable = error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2021" || error.code === "P2010");
    const mentionsAccess = error instanceof Error && /owner_access/i.test(error.message);
    if (!missingTable && !mentionsAccess) throw error;
  }

  const events = await db.auditLog.findMany({
    where: { entityType: "User", entityId: userId, action: { in: ["auth.login", "user.device.revoke", "user.sessions.revoke", "user.suspend", "user.activate", "user.create"] } },
    orderBy: { createdAt: "desc" },
    take: 50,
    select: { id: true, action: true, ipAddress: true, userAgent: true, createdAt: true, newValues: true },
  });

  const actorIsSuperAdmin = isSuperAdmin(session.user);
  const actorIsEmployee = isEmployeeOnly(session.user);
  const manageable = canManageUser(actorIsSuperAdmin, isSuperAdmin(user), isAdmin(user), user.id === session.userId, actorIsEmployee, isManager(user));
  const [canUpdate, canRevoke] = await Promise.all([
    hasPermission("users.update"),
    hasPermission("users.revoke_sessions"),
  ]);
  const [allRoles, allCompanies, permissions] = canUpdate && manageable
    ? await Promise.all([
        db.role.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, key: true, permissions: { select: { permission: { select: { key: true } } } } } }),
        db.company.findMany({ where: { deletedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
        db.permission.findMany({ select: { module: true }, orderBy: { module: "asc" } }),
      ])
    : [[], [], []];
  // A non-SuperAdmin only sees (and can hand out) the companies and partners they hold themselves.
  const [companyScope, partnerScope] = actorIsSuperAdmin ? [null, null] : await Promise.all([actorCompanyScope(), actorPartnerScope()]);
  const companies = companyScope ? allCompanies.filter((company) => companyScope.includes(company.id)) : allCompanies;
  const visibleCompanyAccess = companyScope ? user.companyAccess.filter((access) => companyScope.includes(access.companyId)) : user.companyAccess;
  const visiblePartners = partnerScope ? partners.filter((partner) => partnerScope.includes(partner.id)) : partners;
  const modules = [...new Set(permissions.map((permission) => permission.module))];
  const roles = allRoles
    .filter((role) => canAssignRole(actorIsSuperAdmin, role.key, user.roles[0]?.role.key, actorIsEmployee))
    .map(({ id, name, key, permissions: rolePermissions }) => ({
      id,
      name,
      key,
      createHeld: key === "superadmin" ? [...CREATE_RIGHT_KEYS] : CREATE_RIGHT_KEYS.filter((right) => rolePermissions.some((item) => item.permission.key === right)),
      ceiling: key === "superadmin" ? fullCeiling() : ceilingFromPermissions(rolePermissions.map((item) => item.permission.key)),
      partnerCeiling: key === "superadmin" ? partnerFullCeiling() : partnerCeilingFrom(rolePermissions.map((item) => item.permission.key)),
    }));

  // ---- Read-only access tabs: what is actually in effect for this user (same rules the server enforces, incl. role ceilings + overrides).
  const targetIsSuperAdmin = isSuperAdmin(user);
  const targetRoleKeys = user.roles.map(({ role }) => role.key);
  const editorRoleKeys = session.user.roles.map(({ role }) => role.key);
  // Partner tab / partner WhatsApp rows: only when BOTH the viewer and this user are Admin or SuperAdmin; editable only for an Admin target.
  const partnerHidden = !partnerTabVisible(editorRoleKeys, targetRoleKeys);
  const useGrants = partnerGrantsApply(targetRoleKeys);
  const [rolePermissionRows, scopeCompanies, deviceLimitSetting] = await Promise.all([
    db.rolePermission.findMany({ where: { roleId: { in: user.roles.map(({ roleId }) => roleId) } }, select: { permission: { select: { key: true } } } }),
    db.company.findMany({ where: { deletedAt: null, ...(companyScope ? { id: { in: companyScope } } : {}) }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.applicationSetting.findUnique({ where: { key: DEVICE_LIMIT_SETTING_KEY }, select: { value: true } }),
  ]);
  const rolePermissionKeys = rolePermissionRows.map((row) => row.permission.key);
  const has = permissionChecker(targetIsSuperAdmin, rolePermissionKeys, user.permissionOverrides.map((item) => ({ key: item.permission.key, effect: item.effect })));
  const targetCeiling = roleCeilingOf(targetIsSuperAdmin, rolePermissionKeys);
  // Create rights (companies / sites / upline groups): the user's current state, and which of them the person looking at this page may switch on (only ones they hold).
  const targetOverrides = user.permissionOverrides.map((item) => ({ key: item.permission.key, effect: item.effect }));
  const createStates = CREATE_RIGHTS.map((right) => ({ ...right, state: createRightState(right.key, rolePermissionKeys.includes(right.key), targetOverrides, targetIsSuperAdmin) }));
  const editorCreateHolds = (await Promise.all(CREATE_RIGHT_KEYS.map(async (right) => (actorIsSuperAdmin || (await hasPermission(right))) ? right : null))).filter((right): right is NonNullable<typeof right> => right !== null);
  const [assignableSiteRows, assignableGroupRows] = await Promise.all([assignableSites(), assignableGroups()]);
  const accessByCompany = new Map(user.companyAccess.map((row) => [row.companyId, row]));
  const companyAccessRows = scopeCompanies.map((company) => ({ company, access: effectiveCompanyAccess(accessByCompany.get(company.id), has, targetIsSuperAdmin, targetCeiling) }));
  const grantedCompanies = companyAccessRows.filter((row) => row.access.level !== "None");
  const roleRow = (keys: readonly CapabilityKey[], extra: boolean[] = []): MatrixRow => ({ key: "__role", name: targetIsSuperAdmin ? "Role ceiling (SuperAdmin)" : "Role ceiling (role + overrides)", values: [...keys.map((key) => has(CAPABILITY_PERMISSION[key])), ...extra], muted: true });
  const companyMatrix = (keys: readonly CapabilityKey[]): MatrixRow[] => [roleRow(keys), ...grantedCompanies.map(({ company, access }) => ({ key: company.id, name: company.name, level: access.level, values: keys.map((key) => access.effective[key]) }))];
  const visibleScopePartners = (partnerScope ? partners.filter((partner) => partnerScope.includes(partner.id)) : partners);
  const targetPartnerCeiling = targetIsSuperAdmin ? partnerFullCeiling() : partnerCeilingFrom(rolePermissionKeys);
  const partnerVisibility = partnerHidden || targetIsSuperAdmin ? new Map<string, { visible: boolean; write: boolean }>() : await partnerVisibilityForUser(user.id, visibleScopePartners.map((partner) => partner.id));
  const grantByPartner = new Map(ownerAccess.map((row) => [row.ownerId, row]));
  const partnerAccessRows = partnerHidden ? [] : visibleScopePartners
    .map((partner) => { const visibility = partnerVisibility.get(partner.id) ?? { visible: false, write: false }; return { partner, visibility, access: effectivePartnerAccessUnion(targetIsSuperAdmin, has, visibility, grantByPartner.get(partner.id), useGrants, targetPartnerCeiling) }; })
    .filter((row) => targetIsSuperAdmin || row.access.source !== "none");
  const staleOwnerGrants = useGrants || targetIsSuperAdmin ? 0 : ownerAccess.length;
  const SOURCE_LABEL = { none: "None", company: "Company-derived", grant: "Direct grant", both: "Company + direct grant" } as const;
  const globalDeviceLimit = isDeviceLimitEnabled(deviceLimitSetting?.value);
  const tabs = ACCESS_TABS.filter(([key]) => key !== "partner" || !partnerHidden);
  const tab: AccessTab = (tabs.find(([key]) => key === requestedTab)?.[0] ?? "company") as AccessTab;
  const ENTRY_KEYS = ["entries_view", "entries_create", "entries_edit", "entries_delete"] as const;
  const EXPENSE_KEYS = ["expenses_create", "expenses_edit", "expenses_delete"] as const;
  const OTHER_KEYS = ["settlements_view", "settlements_create", "settlements_edit", "settlements_delete", "reports_view", "reports_create", "company_edit"] as const;

  // In-place editing (same rules as the Edit form, enforced again by the actions): only for users this actor may manage.
  const canEditAccess = canUpdate && manageable && !targetIsSuperAdmin;
  const canEditLimits = canUpdate && manageable;
  // Per-partner grants: an Admin / SuperAdmin editor and an ADMIN target only (same gate as the Add / Edit forms and the server action).
  const canEditPartners = canEditAccess && !partnerHidden && partnerGrantsManageable(editorRoleKeys, targetRoleKeys);
  const editCompanies = scopeCompanies;
  const editInitial = Object.fromEntries(user.companyAccess.filter((row) => !companyScope || companyScope.includes(row.companyId)).map((row) => [row.companyId, companyGrantsOfRow(row)]));
  const actorHeld = canEditAccess && !actorIsSuperAdmin
    ? Object.fromEntries(await Promise.all(editCompanies.map(async (company) => [company.id, Object.fromEntries(await Promise.all(CAPABILITY_KEYS.map(async (key) => [key, await hasCompanyCapability(company.id, key)] as const)))] as const)))
    : undefined;
  const editorRole = { id: user.roles[0]?.roleId ?? "", name: roleLabel0(user.roles), key: user.roles[0]?.role.key ?? "", ceiling: targetCeiling };
  const keyEditor = (title: string, keys: CapabilityKey[], labels: string[], requires?: Partial<Record<CapabilityKey, CapabilityKey[]>>) => canEditAccess
    ? <GrantKeysEditor userId={user.id} title={title} companies={editCompanies} ceiling={targetCeiling} actorHeld={actorHeld as Record<string, Record<CapabilityKey, boolean>> | undefined} initial={editInitial} keys={keys} labels={labels} requires={requires} />
    : null;

  const activeDevices = user.devices.filter((device) => !device.revokedAt).length;
  const roleLabel = user.roles.map(({ role }) => role.name).join(", ") || "-";
  const subtitle = [user.username, user.email, user.phone].filter(Boolean).join(" · ");
  const now = new Date();
  const showActions = manageable && (canUpdate || canRevoke);

  return (
    <>
      <div className="mb-3 flex min-h-9 items-start justify-between gap-2">
        <div className="flex min-w-0 items-start gap-2">
          <LinkButton href="/users" variant="secondary" icon={ArrowLeft} className="shrink-0">All users</LinkButton>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="min-w-0 truncate text-base font-bold tracking-[-0.01em] text-[#0d1a2c] sm:text-lg">{user.displayName}</h1>
              {canUpdate && manageable ? (
                <FormModal compact size="xl" trigger={`Edit ${user.displayName}`} title={`Edit ${user.displayName}`} triggerClassName="!size-7">
                  <EditUserForm
                    modules={modules}
                    roles={roles}
                    companies={companies}
                    partners={visiblePartners}
                    editorRoleKeys={editorRoleKeys}
                    editorCreateHolds={editorCreateHolds}
                    assignableSites={assignableSiteRows}
                    assignableGroups={assignableGroupRows}
                    user={{
                      id: user.id,
                      displayName: user.displayName,
                      username: user.username,
                      email: user.email,
                      phone: user.phone,
                      roleId: user.roles[0]?.roleId ?? "",
                      maxDevices: user.maxDevices,
                      expiresAt: user.expiresAt ? user.expiresAt.toISOString().slice(0, 10) : "",
                      otpEnabled: user.otpEnabled,
                      grants: Object.fromEntries(visibleCompanyAccess.map((access) => [access.companyId, grantsOfRow(access)])),
                      partnerGrants: Object.fromEntries(ownerAccess.filter((row) => !partnerScope || partnerScope.includes(row.ownerId)).map((row) => [row.ownerId, partnerGrantsOfRow(row)])),
                      createDenied: user.permissionOverrides.filter((item) => item.effect === "DENY" && isCreateRightKey(item.permission.key)).map((item) => item.permission.key),
                      createRights: [...grantedCreateRights(user.permissionOverrides.map((item) => ({ key: item.permission.key, effect: item.effect })))],
                      siteAssignments: Object.fromEntries(user.siteAccess.map((row) => [row.siteId, row.level])),
                      groupAssignments: Object.fromEntries(user.uplineGroupAccess.map((row) => [row.groupId, row.level])),
                      overrides: Object.fromEntries(modules.flatMap((module) => {
                        const items = user.permissionOverrides.filter((override) => override.permission.module === module && !isCreateRightKey(override.permission.key));
                        return items.length && items.every((item) => item.effect === items[0].effect) ? [[module, items[0].effect]] : [];
                      })),
                    }}
                  />
                </FormModal>
              ) : null}
            </div>
            {subtitle ? <p className="mt-0.5 text-xs text-[#647386]">{subtitle}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          <StatusBadge tone={user.status === "ACTIVE" ? "success" : "neutral"}>{user.status}</StatusBadge>
          {showActions && canUpdate ? (
            <form autoComplete="off" action={changeUserStatusFromDetailAction}>
              <input type="hidden" name="userId" value={user.id} />
              <input type="hidden" name="status" value={user.status === "ACTIVE" ? "SUSPENDED" : "ACTIVE"} />
              <Button type="submit" size="xs" iconOnly variant="secondary">{user.status === "ACTIVE" ? "Suspend" : "Activate"}</Button>
            </form>
          ) : null}
          {showActions && canRevoke ? (
            <form autoComplete="off" action={revokeUserSessionsFromDetailAction}>
              <input type="hidden" name="userId" value={user.id} />
              <Button type="submit" size="xs" iconOnly variant="secondary">Revoke sessions</Button>
            </form>
          ) : null}
        </div>
      </div>

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7">
        {([
          ["Name", user.displayName],
          ["Username", user.username],
          ["Role", roleLabel],
          ["Status", user.status],
          ["Devices", `${activeDevices}/${user.maxDevices}`],
          ["Last login", stamp(user.lastLoginAt) || "Never"],
          ["Expiry", user.expiresAt ? stamp(user.expiresAt) : "Never"],
        ] as const).map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-lg border bg-white px-3 py-2">
            <div className="truncate text-[11px] font-bold uppercase tracking-wide text-[#647386]">{label}</div>
            <div className="mt-0.5 truncate font-mono text-sm font-bold text-[#0d1a2c]" title={value}>{value}</div>
          </div>
        ))}
      </div>

      <Tabs label="Access sections" active={tab} minTabWidth={120} className="mb-3" items={tabs.map(([key, label]) => ({ key, label, href: `/users/${user.id}?tab=${key}` }))} />

      {tab === "company" ? (
        <AccessMatrix title="Company access" nameHeader="Company" showLevel note={targetIsSuperAdmin ? "SuperAdmin: every company, every action." : "Effective state per company: the grant's toggle AND the role (Custom shows every toggle). Companies not listed = None."} columns={CAPABILITY_KEYS.map(capLabel)} rows={companyMatrix(CAPABILITY_KEYS)} empty="No company access." />
      ) : null}
      {tab === "company" && canEditAccess ? <CompanyAccessEditor userId={user.id} companies={editCompanies} role={editorRole} initial={editInitial} /> : null}

      {tab === "partner" && !partnerHidden ? (
        <AccessMatrix title="Partner access" nameHeader="Partner" showLevel note={targetIsSuperAdmin ? "SuperAdmin: every partner." : "Effective access = company-derived access (partner linked to / a shareholder in one of the user's companies, editable with Full access there) PLUS the direct per-partner grant below, capped by the role. The Level column says which one gives it."} columns={PARTNER_KEYS.map((key) => `${PARTNER_RESOURCE[partnerResource(key)]} ${PARTNER_LABELS[key].toLowerCase()}`)} rows={partnerAccessRows.map(({ partner, access }) => ({ key: partner.id, name: partner.name, level: targetIsSuperAdmin ? access.level : `${access.level} · ${SOURCE_LABEL[access.source]}`, values: PARTNER_KEYS.map((key) => access.effective[key]) }))} empty="No partners visible to this user." />
      ) : null}
      {tab === "partner" && canEditPartners ? <PartnerAccessEditor userId={user.id} partners={visiblePartners} role={{ id: user.roles[0]?.roleId ?? "", name: roleLabel0(user.roles), key: user.roles[0]?.role.key ?? "", ceiling: targetCeiling, partnerCeiling: targetPartnerCeiling }} editorRoleKeys={editorRoleKeys} initial={Object.fromEntries(ownerAccess.filter((row) => !partnerScope || partnerScope.includes(row.ownerId)).map((row) => [row.ownerId, partnerGrantsOfRow(row)]))} /> : null}

      {tab === "agents" ? (
        <AccessMatrix title="Agent access" nameHeader="Company" showLevel note={`View agents (role): ${has("agents.read") ? "On" : "Off"}. Create / edit per company = the company toggle AND the role.`} columns={["Agents create", "Agents edit / assign / deactivate"]} rows={companyMatrix(["agents_create", "agents_edit"])} empty="No company access." />
      ) : null}
      {tab === "agents" ? keyEditor("Change agent rights per company", ["agents_create", "agents_edit"], ["Agents create", "Agents edit / assign / deactivate"]) : null}

      {tab === "ids" ? (
        <AccessMatrix title="ID access" nameHeader="Company" showLevel note={`View IDs (role): ${has("identifiers.read") ? "On" : "Off"}. Create / edit per company = the company toggle AND the role.`} columns={["IDs create", "IDs edit / assign / deactivate"]} rows={companyMatrix(["identifiers_create", "identifiers_edit"])} empty="No company access." />
      ) : null}
      {tab === "ids" ? keyEditor("Change ID rights per company", ["identifiers_create", "identifiers_edit"], ["IDs create", "IDs edit / assign / deactivate"]) : null}

      {tab === "ledger" ? (
        <AccessMatrix title="Ledger & expenses" nameHeader="Company" showLevel note="Entries and expenses per company. Expenses view = role expense view + Entries view (or role expense delete + Expense delete)." columns={["Entries view", "Entries create", "Entries edit", "Entries delete", "Expenses view", "Expenses create", "Expenses edit", "Expenses delete"]}
          rows={[roleRow(ENTRY_KEYS, [has("expenses.read") || has("expenses.delete"), ...EXPENSE_KEYS.map((key) => has(CAPABILITY_PERMISSION[key]))]), ...grantedCompanies.map(({ company, access }) => ({ key: company.id, name: company.name, level: access.level, values: [...ENTRY_KEYS.map((key) => access.effective[key]), access.expensesView, ...EXPENSE_KEYS.map((key) => access.effective[key])] }))]} empty="No company access." />
      ) : null}

      {tab === "ledger" ? keyEditor("Change ledger & expense rights per company", ["entries_view", "entries_create", "entries_edit", "entries_delete", "expenses_create", "expenses_edit", "expenses_delete"], ["Entries view", "Entries create", "Entries edit", "Entries delete", "Expenses create", "Expenses edit", "Expenses delete"]) : null}

      {tab === "whatsapp" ? (
        <>
          {keyEditor("Change WhatsApp send per company", ["reports_send"], ["Send WhatsApp"], { reports_send: ["entries_view", "reports_view"] })}
          <AccessMatrix title="WhatsApp report sends — companies" nameHeader="Company" showLevel note={`Send WhatsApp reports (role): ${has("reports.whatsapp") ? "On" : "Off"}. Per company it also needs Send WhatsApp and Entries view in the grant.`} columns={["Send WhatsApp"]} rows={grantedCompanies.map(({ company, access }) => ({ key: company.id, name: company.name, level: access.level, values: [canSendCompanyWhatsApp(access, has)] }))} empty="No company access." />
          {!partnerHidden ? <AccessMatrix title="WhatsApp report sends — partners" nameHeader="Partner" columns={["Send WhatsApp"]} rows={partnerAccessRows.map(({ partner, access }) => ({ key: partner.id, name: partner.name, values: [access.effective.reports_send && access.effective.entries_view] }))} empty="No partners visible to this user." /> : null}
        </>
      ) : null}

      {tab === "other" ? (
        <>
          <AccessMatrix title="Settlements, reports & company edit" nameHeader="Company" showLevel columns={OTHER_KEYS.map(capLabel)} rows={companyMatrix(OTHER_KEYS)} empty="No company access." />
          {keyEditor("Change settlements, reports & company edit per company", [...OTHER_KEYS], OTHER_KEYS.map(capLabel))}
          <section className="mb-3 overflow-hidden rounded-lg border bg-white" data-testid="create-rights-state">
            <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Create rights</h2></div>
            <div className="space-y-1 px-3 py-2 text-xs">
              {createStates.map((right) => <p key={right.key}><span className="font-semibold">{right.label}:</span> {right.state === "off" ? "Off" : right.state === "role" ? "On (included in the role)" : "On (granted to this user)"}</p>)}
            </div>
          </section>
          <section className="mb-3 overflow-hidden rounded-lg border bg-white" data-testid="assignments-state">
            <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Site and upline group assignments</h2></div>
            <div className="space-y-1 px-3 py-2 text-xs">
              {["superadmin","admin","manager"].includes(user.roles[0]?.role.key ?? "") ? <p>Not used for this role (they keep their usual company scoping).</p> : (
                <>
                  <p><span className="font-semibold">Sites:</span> {user.siteAccess.length ? user.siteAccess.map((row) => `${row.site.name} (${row.level === "FULL" ? "Full" : "Read-only"})`).join(", ") : "None"}</p>
                  <p><span className="font-semibold">Upline groups:</span> {user.uplineGroupAccess.length ? user.uplineGroupAccess.map((row) => `${row.group.name} (${row.level === "FULL" ? "Full" : "Read-only"})`).join(", ") : "None"}</p>
                </>
              )}
            </div>
          </section>
          {canEditAccess && !["superadmin","admin","manager"].includes(user.roles[0]?.role.key ?? "") ? <AssignmentsEditor userId={user.id} sites={assignableSiteRows} groups={assignableGroupRows} initialSites={Object.fromEntries(user.siteAccess.map((row) => [row.siteId, row.level]))} initialGroups={Object.fromEntries(user.uplineGroupAccess.map((row) => [row.groupId, row.level]))} /> : null}
          {canEditAccess ? <CreateRightsEditor userId={user.id} roleHeld={createStates.filter((right) => right.state === "role").map((right) => right.key)} editorHolds={editorCreateHolds} initial={createStates.filter((right) => right.state === "grant").map((right) => right.key)} /> : null}
          <section className="mb-3 overflow-hidden rounded-lg border bg-white">
            <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Role & personal overrides</h2></div>
            <div className="space-y-1 px-3 py-2 text-xs">
              <p><span className="font-semibold">Role:</span> {roleLabel}</p>
              <p><span className="font-semibold">Require OTP at sign-in:</span> <OnOff on={user.otpEnabled} /></p>
              <p><span className="font-semibold">Personal overrides:</span> {user.permissionOverrides.length ? [...new Set(user.permissionOverrides.map((item) => `${isCreateRightKey(item.permission.key) ? CREATE_RIGHTS.find((right) => right.key === item.permission.key)?.label : item.permission.module} (${item.effect === "GRANT" ? "Grant" : "Deny"})`))].join(", ") : "None (role default)"}</p>
              {staleOwnerGrants ? <p className="text-[#9a6700]"><span className="font-semibold">Old per-partner grants:</span> {staleOwnerGrants} kept from before; only Admins use per-partner grants, so these are ignored (they give no access).</p> : null}
            </div>
          </section>
        </>
      ) : null}

      {tab === "devices" ? (
      <>
      {canEditLimits ? <LimitsEditor userId={user.id} maxDevices={user.maxDevices} expiresAt={user.expiresAt ? user.expiresAt.toISOString().slice(0, 10) : ""} /> : null}
      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {([
          ["Device limit", String(user.maxDevices)],
          ["Active devices", String(activeDevices)],
          ["Global device limit", globalDeviceLimit ? "On" : "Off"],
          ["Account expiry", user.expiresAt ? stamp(user.expiresAt) : "Never"],
          ["Status", user.status],
          ["OTP at sign-in", user.otpEnabled ? "On" : "Off"],
        ] as const).map(([label, value]) => (
          <div key={label} className="min-w-0 rounded-lg border bg-white px-3 py-2">
            <div className="truncate text-[11px] font-bold uppercase tracking-wide text-[#647386]">{label}</div>
            <div className="mt-0.5 truncate font-mono text-sm font-bold text-[#0d1a2c]" title={value}>{value}</div>
          </div>
        ))}
      </div>
      <section className="mb-3 overflow-hidden rounded-lg border bg-white">
        <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Devices</h2></div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-left text-xs">
            <thead className={thead}>
              <tr>
                <th className={th}>Device</th>
                <th className={th}>Fingerprint</th>
                <th className={th}>First registered</th>
                <th className={th}>Last seen</th>
                <th className={th}>Status</th>
                {canRevoke && manageable ? <th className={`${th} text-right`}>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {user.devices.map((device) => (
                <tr key={device.id} className="border-t hover:bg-[#fafbfc]">
                  <td className="px-3 py-2 font-semibold">{deviceLabel(device.name)}</td>
                  <td className="px-3 py-2 font-mono" title={device.fingerprint}>{shortFingerprint(device.fingerprint)}</td>
                  <td className="whitespace-nowrap px-3 py-2">{stamp(device.firstSeenAt) || "-"}</td>
                  <td className="whitespace-nowrap px-3 py-2">{stamp(device.lastSeenAt) || "-"}</td>
                  <td className="px-3 py-2"><StatusBadge tone={device.revokedAt ? "neutral" : "success"}>{device.revokedAt ? "Revoked" : "Active"}</StatusBadge></td>
                  {canRevoke && manageable ? (
                    <td className="px-3 py-2 text-right">
                      {!device.revokedAt ? (
                        <form autoComplete="off" action={revokeUserDeviceAction} className="inline">
                          <input type="hidden" name="userId" value={user.id} />
                          <input type="hidden" name="deviceId" value={device.id} />
                          <Button type="submit" size="xs" iconOnly variant="secondary">Revoke</Button>
                        </form>
                      ) : null}
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!user.devices.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No registered devices.</p> : null}
      </section>

      <section className="mb-3 overflow-hidden rounded-lg border bg-white">
        <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Login history</h2></div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left text-xs">
            <thead className={thead}>
              <tr>
                <th className={th}>Logged in</th>
                <th className={th}>IP address</th>
                <th className={th}>Location</th>
                <th className={th}>Browser / OS</th>
                <th className={th}>Device</th>
                <th className={th}>Expires</th>
                <th className={th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {user.sessions.map((row) => {
                const status = sessionStatus(row.revokedAt, row.expiresAt, now);
                return (
                  <tr key={row.id} className="border-t hover:bg-[#fafbfc]">
                    <td className="whitespace-nowrap px-3 py-2">{stamp(row.createdAt) || "-"}</td>
                    <td className="px-3 py-2 font-mono">{row.ipAddress || "-"}</td>
                    <td className="px-3 py-2">{locationFromIp(row.ipAddress)}</td>
                    <td className="px-3 py-2">{browserOsFromUserAgent(row.userAgent)}</td>
                    <td className="px-3 py-2">{row.device ? deviceLabel(row.device.name, row.userAgent) : "-"}</td>
                    <td className="whitespace-nowrap px-3 py-2">{stamp(row.expiresAt) || "-"}</td>
                    <td className="px-3 py-2"><StatusBadge tone={status === "Active" ? "success" : "neutral"}>{status}</StatusBadge></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!user.sessions.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No login sessions.</p> : null}
      </section>

      <section className="overflow-hidden rounded-lg border bg-white">
        <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">Account events</h2></div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-xs">
            <thead className={thead}>
              <tr>
                <th className={th}>When</th>
                <th className={th}>Event</th>
                <th className={th}>IP address</th>
                <th className={th}>Location</th>
                <th className={th}>Browser / OS</th>
              </tr>
            </thead>
            <tbody>
              {events.map((event) => (
                <tr key={event.id} className="border-t hover:bg-[#fafbfc]">
                  <td className="whitespace-nowrap px-3 py-2">{stamp(event.createdAt) || "-"}</td>
                  <td className="px-3 py-2">{auditActionLabel(event.action)}</td>
                  <td className="px-3 py-2 font-mono">{event.ipAddress || "-"}</td>
                  <td className="px-3 py-2">{locationFromIp(event.ipAddress)}</td>
                  <td className="px-3 py-2">{browserOsFromUserAgent(event.userAgent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!events.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No login or access events yet.</p> : null}
      </section>
      </>
      ) : null}
    </>
  );
}
