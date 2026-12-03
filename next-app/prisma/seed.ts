import { hash } from "bcryptjs";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const roleDefinitions = [
  { key: "superadmin", name: "SuperAdmin", description: "Complete platform access" },
  { key: "admin", name: "Admin", description: "Company and user administration" },
  { key: "manager", name: "Manager", description: "Operational management; entry deletes only, no record deletes, settings, users or backups" },
  { key: "employee", name: "Employee", description: "View-only; entries, settlements and entry deletes only where a company or partner grant allows" },
] as const;

const permissionDefinitions = {
  dashboard: ["read"],
  companies: ["read", "create", "update", "delete"],
  agents: ["read", "create", "update", "delete"],
  ledger: ["read", "create", "update", "delete", "restore"],
  identifiers: ["read", "create", "update", "delete"],
  settlements: ["read", "create", "reverse"],
  uplines: ["read", "create", "update", "delete", "distribute"],
  // Create-only rights (3 Dec 2026): creating a site / an upline group is its own permission so it can be granted to a single user (personal override)
  // without opening the whole uplines module. SuperAdmin, Admin and Manager hold them through their role (as they held uplines.create before).
  sites: ["read", "create", "update"],
  upline_groups: ["read", "create", "update"],
  shareholders: ["read", "create", "update", "delete", "distribute"],
  owners: ["read", "create", "update", "delete"],
  expenses: ["read", "create", "update", "delete"],
  reports: ["read", "generate", "export", "deliver", "whatsapp"],
  whatsapp: ["read", "connect", "disconnect", "send"],
  users: ["read", "create", "update", "delete", "revoke_sessions"],
  roles: ["read", "manage"],
  audit: ["read", "export"],
  settings: ["read", "update"],
  backups: ["read", "create", "download", "restore", "delete"],
  database: ["read", "export", "manage"],
} as const;

const adminDeniedModules = new Set(["database"]);
const managerActions = new Set(["read", "create", "update", "generate", "export", "deliver", "send"]);
// Employee: view on companies, agents, IDs and reports (incl. downloads); may CREATE, EDIT, ASSIGN and DEACTIVATE agents and IDs (3 Dec 2026, owner decision)
// but only on companies where the user's per-company grant switches that on (Full access, or Custom agents_create / agents_edit / identifiers_create /
// identifiers_edit). Never permanent delete (agents.delete / identifiers.delete stay off; deactivate is a soft status change). Entries and settlements can be created/edited likewise only where the per-company grant allows (company_access.permissions);
// partners are company-derived (no per-partner grants for Employee). Never delete/reverse records, settings or user management.
const employeePermissionKeys = new Set([
  "dashboard.read", "companies.read", "agents.read", "identifiers.read",
  "agents.create", "identifiers.create", "agents.update", "identifiers.update",
  "ledger.read", "ledger.create", "ledger.update",
  "settlements.read", "settlements.create",
  "reports.read", "reports.export",
  // Partners / Owners are hidden from Employees and Managers entirely (3 Dec 2026): no role permission, and partner-access.ts also refuses those
  // roles even if a personal override or company link would otherwise allow it. Only Admin / SuperAdmin see the module.
  // Entry-level deletes only (soft delete / reverse, restorable). Never records (agents, IDs, partners, companies, upline groups).
  "ledger.delete", "settlements.reverse", "expenses.delete",
]);
// Manager also gets the entry-level deletes; record deletes stay with Admin/SuperAdmin.
const managerEntryDeleteKeys = new Set(["ledger.delete", "settlements.reverse", "expenses.delete"]);
// "Send WhatsApp reports" is always on for SuperAdmin, Admin, Manager and Employee (the per-role switch was removed, 3 Dec 2026); each company /
// partner grant's Send WhatsApp toggle still decides who may send. Re-running the seed re-adds it.
const ROLE_TOGGLE_KEYS = new Set(["reports.whatsapp"]);
const roleToggleDefaults: Record<string, string[]> = { "reports.whatsapp": ["superadmin", "admin", "manager", "employee"] };

function normalize(value: string) {
  return value.trim().toLocaleLowerCase("en-US");
}

async function seedRolesAndPermissions() {
  const roles = new Map<string, string>();

  for (const definition of roleDefinitions) {
    const role = await prisma.role.upsert({
      where: { key: definition.key },
      update: { name: definition.name, description: definition.description, isSystem: true },
      create: { ...definition, isSystem: true },
    });
    roles.set(definition.key, role.id);
  }

  for (const [module, actions] of Object.entries(permissionDefinitions)) {
    for (const action of actions) {
      const key = `${module}.${action}`;
      const permission = await prisma.permission.upsert({
        where: { key },
        update: { module, action },
        create: { key, module, action },
      });

      if (ROLE_TOGGLE_KEYS.has(key)) {
        const defaults = roleToggleDefaults[key] ?? ["superadmin"];
        await prisma.rolePermission.createMany({ data: defaults.map((roleKey) => ({ roleId: roles.get(roleKey)!, permissionId: permission.id })), skipDuplicates: true });
        continue;
      }
      const grants = ["superadmin"];
      if (!adminDeniedModules.has(module)) grants.push("admin");
      if (managerActions.has(action) && !["users", "roles", "settings", "backups", "database", "audit", "owners"].includes(module)) {
        grants.push("manager");
      }
      if (managerEntryDeleteKeys.has(key) && !grants.includes("manager")) grants.push("manager");
      if (employeePermissionKeys.has(key)) grants.push("employee");

      await prisma.rolePermission.createMany({
        data: grants.map((roleKey) => ({ roleId: roles.get(roleKey)!, permissionId: permission.id })),
        skipDuplicates: true,
      });
      // Manager and Employee are fixed sets: drop any grant of this permission they should no longer hold (keeps the seed idempotent after a change).
      await prisma.rolePermission.deleteMany({
        where: { permissionId: permission.id, roleId: { in: ["manager", "employee"].filter((roleKey) => !grants.includes(roleKey)).map((roleKey) => roles.get(roleKey)!) } },
      });
    }
  }

  return roles;
}

async function seedSuperAdmin(superAdminRoleId: string) {
  const username = process.env.SEED_SUPERADMIN_USERNAME?.trim();
  const email = process.env.SEED_SUPERADMIN_EMAIL?.trim();
  const password = process.env.SEED_SUPERADMIN_PASSWORD;

  if (!username || !password || password.length < 8) {
    throw new Error("SEED_SUPERADMIN_USERNAME and an 8-character (or longer) SEED_SUPERADMIN_PASSWORD are required.");
  }

  const user = await prisma.user.upsert({
    where: { normalizedUsername: normalize(username) },
    update: {
      username,
      email: email || null,
      normalizedEmail: email ? normalize(email) : null,
      displayName: "Super Administrator",
      status: "ACTIVE",
    },
    create: {
      username,
      normalizedUsername: normalize(username),
      email: email || null,
      normalizedEmail: email ? normalize(email) : null,
      passwordHash: await hash(password, 12),
      displayName: "Super Administrator",
    },
  });

  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: user.id, roleId: superAdminRoleId } },
    update: {},
    create: { userId: user.id, roleId: superAdminRoleId },
  });
}

async function seedSettings() {
  const settings = [
    ["site.branding", { title: "Maibook", compactInterface: true, primaryColor: "#c9952e" }],
    ["integrations.email", { enabled: false, provider: "sendgrid" }],
    ["integrations.sms", { enabled: false, provider: "twilio" }],
    ["integrations.whatsapp", { enabled: false, reportModes: ["TEXT", "IMAGE", "BOTH"] }],
    ["backups.policy", { enabled: true, schedule: "0 2 * * *", retentionDays: 30 }],
  ] as const;

  for (const [key, value] of settings) {
    await prisma.applicationSetting.upsert({
      where: { key },
      update: { value },
      create: { key, value },
    });
  }
}

async function main() {
  const roles = await seedRolesAndPermissions();
  await seedSuperAdmin(roles.get("superadmin")!);
  await seedSettings();
  console.log("Seeded roles, permissions, settings, and the local SuperAdmin account.");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
