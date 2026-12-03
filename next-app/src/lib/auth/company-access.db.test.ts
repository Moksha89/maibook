import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Employee / Manager roles and per-company grants, on a throw-away Postgres (migrations + the real seed), through the REAL
 * permission helpers and server actions. Only the session and Next's redirect helpers are faked. Nothing touches the local app DB.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  forbidden: () => { throw new Error("FORBIDDEN"); },
  unauthorized: () => { throw new Error("UNAUTHORIZED"); },
  notFound: () => { throw new Error("NOTFOUND"); },
}));
vi.mock("@/lib/db", () => ({ get db() { return (globalThis as { __grantsDb?: PrismaClient }).__grantsDb; } }));

type SessionShape = { userId: string; user: { roles: { roleId: string; role: { key: string } }[]; permissionOverrides: never[] } };
let session: SessionShape | null = null;
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => { if (!session) throw new Error("UNAUTHORIZED"); return session; } }));

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
const PRISMA = join(process.cwd(), "node_modules/.bin/prisma");
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; } server.close(() => resolve(address.port)); }); server.on("error", reject); });
}

const ALL = ["entries_view", "entries_create", "entries_edit", "entries_delete", "settlements_view", "settlements_create", "settlements_edit", "settlements_delete", "reports_view", "reports_create", "reports_send", "expenses_create", "expenses_edit", "expenses_delete", "agents_create", "agents_edit", "identifiers_create", "identifiers_edit", "company_edit"] as const;
// Entry-level (soft) deletes every role may hold; record deletes (agents, IDs, partners, companies, upline groups) never for Employee/Manager.
const ENTRY_DELETES = new Set(["ledger.delete", "settlements.reverse", "expenses.delete"]);
const RECORD_DELETES = ["agents.delete", "identifiers.delete", "owners.delete", "companies.delete", "uplines.delete", "shareholders.delete", "backups.delete", "users.delete"];
const on = (...keys: (typeof ALL)[number][]) => Object.fromEntries(keys.map((key) => [key, true]));
const READ_ONLY = on("entries_view", "settlements_view", "reports_view");

describe("Employee and Manager roles with per-company grants", () => {
  let workdir = "";
  let started = false;
  let prisma: PrismaClient;
  let url = "";
  const role: Record<string, string> = {};
  let companyA = "", companyB = "", agentId = "", identA = "", identB = "", settlementA = "";
  let superId = "";
  const userIds: Record<string, string> = {};
  let actions: typeof import("@/app/(app)/users/actions");
  let settlementActions: typeof import("@/app/(app)/settlements/actions");
  let perms: typeof import("@/lib/auth/permissions");

  const as = async (userId: string) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    session = { userId, user: { roles: user.roles.map((row) => ({ roleId: row.roleId, role: { key: row.role.key } })), permissionOverrides: [] } };
  };
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };
  const newUser = (name: string, roleKey: string, grants: Record<string, Record<string, boolean>>) => {
    return as(superId).then(() => actions.createUserAction({}, form({ username: name, displayName: name, password: "Str0ng!Passw0rd#1", roleId: role[roleKey]!, maxDevices: "6", companyGrants: JSON.stringify(grants) }))).then(async (result) => {
      expect(result.status).toBe("success");
      userIds[name] = (await prisma.user.findUniqueOrThrow({ where: { username: name } })).id;
    });
  };
  const bulk = (companyId: string, identifierId: string) => settlementActions.createBulkSettlementAction({}, form({ rows: JSON.stringify([{ companyId, identifierId, amount: 100, settlementDate: "2026-12-01", idempotencyKey: crypto.randomUUID() }]) }));
  const settlementCount = (companyId: string) => prisma.settlement.count({ where: { companyId } });

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-grants-pg-"));
    const port = await freePort();
    execFileSync(join(PG_BIN, "initdb"), ["-D", join(workdir, "data"), "--auth=trust", "--no-sync", "-U", "box", "--locale=C"], { stdio: "pipe" });
    execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-l", join(workdir, "log"), "-o", `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`, "-w", "start"], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "grants"], { stdio: "pipe" });
    url = `postgresql://box@127.0.0.1:${port}/grants`;
    const env = { ...process.env, DATABASE_URL: url, SEED_SUPERADMIN_USERNAME: "e2e-super", SEED_SUPERADMIN_PASSWORD: "Str0ng!Passw0rd#1", PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` };
    execFileSync(PRISMA, ["migrate", "deploy"], { cwd: process.cwd(), env, stdio: "pipe" });
    execFileSync(TSX, ["prisma/seed.ts"], { cwd: process.cwd(), env, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    (globalThis as { __grantsDb?: PrismaClient }).__grantsDb = prisma;
    for (const row of await prisma.role.findMany()) role[row.key] = row.id;
    superId = (await prisma.user.findUniqueOrThrow({ where: { username: "e2e-super" } })).id;
    const company = (name: string) => prisma.company.create({ data: { name, normalizedName: name.toLowerCase(), slug: name.toLowerCase() } }).then((row) => row.id);
    companyA = await company("E2E-GRANT-A"); companyB = await company("E2E-GRANT-B");
    agentId = (await prisma.agent.create({ data: { name: "E2E-GRANT-AG", normalizedName: "e2e-grant-ag" } })).id;
    const identifier = async (companyId: string, value: string) => {
      await prisma.companyAgent.create({ data: { companyId, agentId } });
      const row = await prisma.agentIdentifier.create({ data: { companyId, agentId, value, normalizedValue: value.toLowerCase(), type: "AGENT", percentageRate: "20" } });
      await prisma.identifierAgentAssignment.create({ data: { identifierId: row.id, agentId, splitPercentage: "20", position: 0, effectiveFrom: new Date("2020-01-01T00:00:00Z") } });
      return row.id;
    };
    identA = await identifier(companyA, "E2E-GRANT-ID-A"); identB = await identifier(companyB, "E2E-GRANT-ID-B");
    actions = await import("@/app/(app)/users/actions");
    settlementActions = await import("@/app/(app)/settlements/actions");
    perms = await import("@/lib/auth/permissions");
    // Seed one settlement on A (as the SuperAdmin) so remark / reverse refusals have something to point at.
    await as(superId);
    expect((await bulk(companyA, identA)).status).toBe("success");
    settlementA = (await prisma.settlement.findFirstOrThrow({ where: { companyId: companyA } })).id;
    await newUser("e2e-emp-ro", "employee", { [companyA]: READ_ONLY });
    await newUser("e2e-emp-full", "employee", { [companyA]: on(...ALL) });
    await newUser("e2e-mgr-full-a-custom-b", "manager", { [companyA]: on(...ALL), [companyB]: on("entries_view", "entries_create") });
  }, 240_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (started) { try { execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "immediate", "stop"], { stdio: "pipe" }); } catch { /* already stopped */ } }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  });

  describe("how the roles are seeded", () => {
    const keysOf = async (roleKey: string) => new Set((await prisma.rolePermission.findMany({ where: { role: { key: roleKey } }, include: { permission: true } })).map((row) => row.permission.key));

    it("Employee: view on companies/agents/IDs/reports and create/edit/deactivate agents + IDs (never delete) via grants, entries + settlements + entry deletes only via grants, never record deletes, WhatsApp reports always on (grant decides), no WhatsApp admin, settings or users", async () => {
      const keys = await keysOf("employee");
      expect([...keys].sort()).toEqual(["agents.create", "agents.read", "agents.update", "companies.read", "dashboard.read", "expenses.delete", "identifiers.create", "identifiers.read", "identifiers.update", "ledger.create", "ledger.delete", "ledger.read", "ledger.update", "reports.export", "reports.read", "reports.whatsapp", "settlements.create", "settlements.read", "settlements.reverse"]);
      for (const key of keys) if (!ENTRY_DELETES.has(key) && key !== "reports.whatsapp") expect(key).not.toMatch(/\.(delete|reverse|restore|manage|connect|disconnect|send|deliver|distribute|revoke_sessions|whatsapp)$/);
      for (const key of RECORD_DELETES) expect(keys.has(key), key).toBe(false);
      for (const area of ["users", "roles", "settings", "backups", "database", "whatsapp", "audit", "owners"]) expect([...keys].some((key) => key.startsWith(`${area}.`))).toBe(false);
    });

    it("Employee may create / edit / assign / deactivate agents and IDs (3 Dec 2026) but never delete them", async () => {
      const keys = await keysOf("employee");
      for (const key of ["agents.create", "agents.update", "identifiers.create", "identifiers.update"]) expect(keys.has(key), key).toBe(true);
      for (const key of ["agents.delete", "identifiers.delete"]) expect(keys.has(key), key).toBe(false);
    });

    it("Manager: view/create/edit incl. settlements, reports, WhatsApp report sends and entry deletes; no settings, users/roles, backups, database, audit, record deletes", async () => {
      const keys = await keysOf("manager");
      for (const key of ["agents.create", "agents.update", "companies.create", "companies.update", "identifiers.create", "identifiers.update", "ledger.create", "ledger.update", "settlements.create", "reports.generate", "reports.export", "reports.deliver", "whatsapp.send", "reports.whatsapp", "ledger.delete", "settlements.reverse", "expenses.delete"]) expect(keys.has(key)).toBe(true);
      for (const area of ["users", "roles", "settings", "backups", "database", "audit", "owners"]) expect([...keys].some((key) => key.startsWith(`${area}.`)), area).toBe(false);
      for (const key of keys) if (!ENTRY_DELETES.has(key)) expect(key).not.toMatch(/\.(delete|reverse|restore|connect|disconnect|manage)$/);
      for (const key of RECORD_DELETES) expect(keys.has(key), key).toBe(false);
      expect(keys.has("whatsapp.connect")).toBe(false);
      expect(keys.has("owners.read")).toBe(false);
    });

    it("the seed is idempotent (a second run changes nothing)", async () => {
      const before = await prisma.rolePermission.count();
      const env = { ...process.env, DATABASE_URL: url, SEED_SUPERADMIN_USERNAME: "e2e-super", SEED_SUPERADMIN_PASSWORD: "Str0ng!Passw0rd#1", PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` };
      execFileSync(TSX, ["prisma/seed.ts"], { cwd: process.cwd(), env, stdio: "pipe" });
      expect(await prisma.rolePermission.count()).toBe(before);
    });
  });

  describe("role assignment from the users admin", () => {
    it("stores the chosen role and the per-company toggles, clamped to the role (Employee keeps entry deletes and Send WhatsApp, loses Generate; level stays READ for custom sets)", async () => {
      const rows = await prisma.companyAccess.findMany({ where: { userId: userIds["e2e-emp-full"] } });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ companyId: companyA, level: "FULL" });
      expect(rows[0]!.permissions).toMatchObject({ entries_view: true, entries_create: true, entries_edit: true, entries_delete: true, settlements_create: true, settlements_edit: true, settlements_delete: true, reports_view: true, reports_create: false, reports_send: true });
      const ro = await prisma.companyAccess.findFirstOrThrow({ where: { userId: userIds["e2e-emp-ro"] } });
      expect(ro.level).toBe("READ");
      const mgr = await prisma.companyAccess.findMany({ where: { userId: userIds["e2e-mgr-full-a-custom-b"] }, orderBy: { companyId: "asc" } });
      expect(mgr.find((row) => row.companyId === companyB)).toMatchObject({ level: "READ" });
      expect((mgr.find((row) => row.companyId === companyB)!.permissions as Record<string, boolean>).settlements_view).toBe(false);
      expect((mgr.find((row) => row.companyId === companyA)!.permissions as Record<string, boolean>).entries_delete).toBe(true);
      for (const [name, roleKey] of [["e2e-emp-ro", "employee"], ["e2e-emp-full", "employee"], ["e2e-mgr-full-a-custom-b", "manager"]] as const) {
        expect((await prisma.userRole.findMany({ where: { userId: userIds[name] } })).map((row) => row.roleId)).toEqual([role[roleKey]]);
      }
    });

    it("switching a user from Employee to Manager re-saves the grants against the new role", async () => {
      await newUser("e2e-switch", "employee", { [companyA]: on(...ALL) });
      await as(superId);
      const result = await actions.updateUserAction({}, form({ userId: userIds["e2e-switch"]!, displayName: "e2e-switch", roleId: role.manager!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: on(...ALL) }) }));
      expect(result.status).toBe("success");
      const row = await prisma.companyAccess.findFirstOrThrow({ where: { userId: userIds["e2e-switch"] } });
      expect(row.permissions).toMatchObject({ reports_create: true, reports_send: true, entries_delete: true });
    });

    it("None = no row: a company set to nothing is not stored", async () => {
      await as(superId);
      const result = await actions.updateUserAction({}, form({ userId: userIds["e2e-switch"]!, displayName: "e2e-switch", roleId: role.manager!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: {} }) }));
      expect(result.status).toBe("success");
      expect(await prisma.companyAccess.count({ where: { userId: userIds["e2e-switch"] } })).toBe(0);
    });

    it("an Employee or Manager cannot create or edit users", async () => {
      await as(userIds["e2e-emp-full"]!);
      await expect(actions.createUserAction({}, form({ username: "e2e-nope", displayName: "E2E Grant X", password: "Str0ng!Passw0rd#1", roleId: role.employee!, maxDevices: "6" }))).rejects.toThrow("FORBIDDEN");
      await as(userIds["e2e-mgr-full-a-custom-b"]!);
      await expect(actions.createUserAction({}, form({ username: "e2e-nope", displayName: "E2E Grant X", password: "Str0ng!Passw0rd#1", roleId: role.employee!, maxDevices: "6" }))).rejects.toThrow("FORBIDDEN");
      await expect(actions.updateUserAction({}, form({ userId: userIds["e2e-emp-ro"]!, displayName: "E2E Grant X", roleId: role.manager!, maxDevices: "6" }))).rejects.toThrow("FORBIDDEN");
      expect(await prisma.user.count({ where: { username: "e2e-nope" } })).toBe(0);
    });
  });

  describe("Employee, Read Only on company A and nothing on B", () => {
    it("can view A's entries, settlements and reports, but nothing in B", async () => {
      await as(userIds["e2e-emp-ro"]!);
      for (const key of ["entries_view", "settlements_view", "reports_view"] as const) {
        expect(await perms.hasCompanyCapability(companyA, key)).toBe(true);
        expect(await perms.hasCompanyCapability(companyB, key)).toBe(false);
        expect(await perms.companyIdsWithCapability(key)).toEqual([companyA]);
      }
      expect(await perms.companyScopeFor("entries_view")).toEqual({ id: { in: [companyA] } });
    });

    it("is refused every write on A: entries, settlements (post, bulk, remark, reverse), reports", async () => {
      await as(userIds["e2e-emp-ro"]!);
      for (const key of ["entries_create", "entries_edit", "entries_delete", "settlements_create", "settlements_edit", "settlements_delete", "reports_create"] as const) {
        expect(await perms.hasCompanyCapability(companyA, key)).toBe(false);
        await expect(perms.requireCompanyCapability(companyA, key)).rejects.toThrow("FORBIDDEN");
      }
      const before = await settlementCount(companyA);
      await expect(bulk(companyA, identA)).rejects.toThrow("FORBIDDEN");
      await expect(settlementActions.updateSettlementRemarkAction(form({ settlementId: settlementA, remarks: "hacked" }))).rejects.toThrow("FORBIDDEN");
      await expect(settlementActions.reverseSettlementAction(form({ settlementId: settlementA }))).rejects.toThrow("FORBIDDEN");
      expect(await settlementCount(companyA)).toBe(before);
      expect((await prisma.settlement.findUniqueOrThrow({ where: { id: settlementA } })).status).toBe("POSTED");
    });

    it("cannot post on B either (no grant row at all)", async () => {
      await as(userIds["e2e-emp-ro"]!);
      await expect(bulk(companyB, identB)).rejects.toThrow("FORBIDDEN");
      expect(await settlementCount(companyB)).toBe(0);
    });
  });

  describe("Employee, Full Access on A", () => {
    it("can post settlements (single bulk call), edit the remark and delete entries / reverse settlements on A (entry-level), but never generate reports (Send WhatsApp follows the grant)", async () => {
      await as(userIds["e2e-emp-full"]!);
      const before = await settlementCount(companyA);
      const result = await bulk(companyA, identA);
      expect(result.status).toBe("success");
      expect(await settlementCount(companyA)).toBe(before + 1);
      expect((await settlementActions.updateSettlementRemarkAction(form({ settlementId: settlementA, remarks: "e2e remark" }))).status).toBe("success");
      // Entry-level delete: reverse the settlement this test just posted (soft; settlementA stays POSTED for the later checks).
      const mine = await prisma.settlement.findFirstOrThrow({ where: { companyId: companyA, id: { not: settlementA }, status: "POSTED" }, orderBy: { createdAt: "desc" } });
      await settlementActions.reverseSettlementAction(form({ settlementId: mine.id }));
      expect((await prisma.settlement.findUniqueOrThrow({ where: { id: mine.id } })).status).not.toBe("POSTED");
      expect(await perms.hasCompanyCapability(companyA, "reports_create")).toBe(false);
      expect(await perms.hasCompanyCapability(companyA, "reports_send")).toBe(true);
      for (const key of ["entries_create", "entries_edit", "entries_delete", "settlements_create", "settlements_edit", "settlements_delete"] as const) expect(await perms.hasCompanyCapability(companyA, key)).toBe(true);
    });

    it("is still refused on B", async () => {
      await as(userIds["e2e-emp-full"]!);
      await expect(bulk(companyB, identB)).rejects.toThrow("FORBIDDEN");
    });

    it("a tampered row that claims everything still cannot generate reports or delete records: the role ceiling is checked at use time", async () => {
      await prisma.companyAccess.update({ where: { userId_companyId: { userId: userIds["e2e-emp-full"]!, companyId: companyA } }, data: { level: "READ", permissions: on(...ALL) } });
      await as(userIds["e2e-emp-full"]!);
      expect(await perms.hasCompanyCapability(companyA, "reports_create")).toBe(false);
      // reports_send is no longer capped for Employee: Send WhatsApp reports is always on for every role (only the grant decides).
      for (const key of RECORD_DELETES) expect(await perms.hasPermission(key), key).toBe(false);
    });

    it("Send WhatsApp reports is always on for Employee: the company grant's Send WhatsApp toggle alone decides", async () => {
      await newUser("e2e-emp-send", "employee", { [companyA]: on("entries_view", "reports_view", "reports_send"), [companyB]: on("entries_view", "reports_view") });
      await as(userIds["e2e-emp-send"]!);
      expect(await perms.hasPermission("reports.whatsapp")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "reports_send")).toBe(true);
      expect(await perms.hasCompanyCapability(companyB, "reports_send")).toBe(false);
    });
  });

  describe("Manager with a custom grant on B (entries view + create, no settlements)", () => {
    it("sees B's entries and may create entries there, but cannot edit them, and has no settlements or reports on B", async () => {
      await as(userIds["e2e-mgr-full-a-custom-b"]!);
      expect(await perms.hasCompanyCapability(companyB, "entries_view")).toBe(true);
      expect(await perms.hasCompanyCapability(companyB, "entries_create")).toBe(true);
      expect(await perms.hasCompanyCapability(companyB, "entries_edit")).toBe(false);
      for (const key of ["settlements_view", "settlements_create", "settlements_edit", "reports_view", "reports_create"] as const) expect(await perms.hasCompanyCapability(companyB, key)).toBe(false);
      expect(await perms.companyIdsWithCapability("settlements_view")).toEqual([companyA]);
      expect((await perms.companyIdsWithCapability("entries_view"))!.sort()).toEqual([companyA, companyB].sort());
      await expect(bulk(companyB, identB)).rejects.toThrow("FORBIDDEN");
      expect(await settlementCount(companyB)).toBe(0);
    });

    it("has full manager rights on A (post, remark, entry deletes, WhatsApp send) but never record deletes; no entry delete on B (not in its grant)", async () => {
      await as(userIds["e2e-mgr-full-a-custom-b"]!);
      expect((await bulk(companyA, identA)).status).toBe("success");
      for (const key of ["reports_create", "reports_send", "entries_delete", "settlements_delete"] as const) expect(await perms.hasCompanyCapability(companyA, key), key).toBe(true);
      expect(await perms.hasCompanyCapability(companyB, "entries_delete")).toBe(false);
      for (const key of RECORD_DELETES) expect(await perms.hasPermission(key), key).toBe(false);
    });

    it("is refused system-level settings, users/roles management, backups, database and WhatsApp connection", async () => {
      await as(userIds["e2e-mgr-full-a-custom-b"]!);
      for (const key of ["settings.read", "settings.update", "users.read", "users.create", "users.update", "roles.manage", "backups.create", "backups.restore", "database.manage", "whatsapp.connect", "whatsapp.disconnect", "audit.read"]) {
        expect(await perms.hasPermission(key), key).toBe(false);
        await expect(perms.requirePermission(key)).rejects.toThrow("FORBIDDEN");
      }
      expect(await perms.hasPermission("whatsapp.send")).toBe(true);
      expect(await perms.hasPermission("reports.whatsapp")).toBe(true);
    });
  });

  describe("rows saved before granular toggles (permissions NULL) keep working through their level", () => {
    it("READ = view only, FULL = everything the role allows", async () => {
      await newUser("e2e-legacy", "manager", {});
      await prisma.companyAccess.createMany({ data: [{ userId: userIds["e2e-legacy"]!, companyId: companyA, level: "READ" }, { userId: userIds["e2e-legacy"]!, companyId: companyB, level: "FULL" }] });
      await as(userIds["e2e-legacy"]!);
      expect(await perms.hasCompanyCapability(companyA, "entries_view")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "entries_create")).toBe(false);
      expect(await perms.hasCompanyCapability(companyB, "settlements_create")).toBe(true);
      expect(await perms.hasCompanyCapability(companyB, "entries_delete")).toBe(true);
    });
  });

  describe("role-QA fixes: creator access, admin scope, record toggles", () => {
    const grantsOf = async (name: string, companyId: string) => (await prisma.companyAccess.findUnique({ where: { userId_companyId: { userId: userIds[name]!, companyId } } }));
    const company = (name: string) => form({ name, code: "", companyType: "WHATSAPP", contactPhone: "", contactEmail: "", notes: "", currency: "INR", defaultRate: "" });

    it("a Manager who creates a company gets FULL access to it in the same create, and can open it; a SuperAdmin gets no row", async () => {
      await newUser("e2e-creator", "manager", {});
      await as(userIds["e2e-creator"]!);
      const companyActions = await import("@/app/(app)/companies/actions");
      expect((await companyActions.createCompanyAction({}, company("E2E-GRANT-MADE"))).status).toBe("success");
      const made = await prisma.company.findFirstOrThrow({ where: { name: "E2E-GRANT-MADE" } });
      expect(await grantsOf("e2e-creator", made.id)).toMatchObject({ level: "FULL" });
      await expect(perms.requireCompanyAccess(made.id, "READ")).resolves.toBeUndefined();
      expect(await perms.hasCompanyCapability(made.id, "entries_create")).toBe(true);
      await as(superId);
      expect((await companyActions.createCompanyAction({}, company("E2E-GRANT-SUPERMADE"))).status).toBe("success");
      const superMade = await prisma.company.findFirstOrThrow({ where: { name: "E2E-GRANT-SUPERMADE" } });
      expect(await prisma.companyAccess.count({ where: { companyId: superMade.id } })).toBe(0);
    });

    it("an Admin can only hand out companies and toggles they hold: others are refused on create and update, rows outside their scope survive an update", async () => {
      await as(superId);
      await newUser("e2e-adm", "admin", { [companyA]: on(...ALL) });
      await newUser("e2e-target", "employee", { [companyB]: READ_ONLY });
      await as(userIds["e2e-adm"]!);
      // Company B is not the Admin's: refused to create anyone with it.
      const refused = await actions.createUserAction({}, form({ username: "e2e-by-adm", displayName: "E2E Grant X", password: "abcdefgh", roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [companyB]: READ_ONLY }) }));
      expect(refused.status).toBe("error");
      expect(await prisma.user.count({ where: { username: "e2e-by-adm" } })).toBe(0);
      const allowed = await actions.createUserAction({}, form({ username: "e2e-by-adm", displayName: "E2E Grant X", password: "abcdefgh", roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: READ_ONLY }) }));
      expect(allowed, JSON.stringify(allowed)).toMatchObject({ status: "success" });
      // Updating a user the Admin may manage keeps the access the Admin cannot see (company B) and still refuses new access beyond the Admin's own.
      const target = userIds["e2e-target"]!;
      const result = await actions.updateUserAction({}, form({ userId: target, displayName: "e2e-target", roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: READ_ONLY }) }));
      expect(result, JSON.stringify(result)).toMatchObject({ status: "success" });
      expect(await grantsOf("e2e-target", companyB)).not.toBeNull();
      expect(await grantsOf("e2e-target", companyA)).not.toBeNull();
      // A Custom-limited Admin cannot give Full access.
      await as(superId);
      await newUser("e2e-adm-lim", "admin", { [companyA]: on("entries_view", "entries_create") });
      await as(userIds["e2e-adm-lim"]!);
      const beyond = await actions.createUserAction({}, form({ username: "e2e-beyond", displayName: "E2E Grant X", password: "abcdefgh", roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: on(...ALL) }) }));
      expect(beyond.status).toBe("error");
    });

    it("only a SuperAdmin can create, promote, suspend or reset another Admin; an Admin can still manage their own account", async () => {
      await as(superId);
      await newUser("e2e-adm2", "admin", {});
      await as(userIds["e2e-adm"]!);
      const mk = await actions.createUserAction({}, form({ username: "e2e-adm3", displayName: "E2E Grant X", password: "abcdefgh", roleId: role.admin!, maxDevices: "6" }));
      expect(mk.status).toBe("error");
      const reset = await actions.updateUserAction({}, form({ userId: userIds["e2e-adm2"]!, displayName: "E2E hacked", roleId: role.admin!, maxDevices: "6", newPassword: "abcdefgh" }));
      expect(reset.status).toBe("error");
      await expect(actions.changeUserStatusAction(form({ userId: userIds["e2e-adm2"]!, status: "SUSPENDED" }))).rejects.toThrow("FORBIDDEN");
      const self = await actions.updateUserAction({}, form({ userId: userIds["e2e-adm"]!, displayName: "e2e-adm", roleId: role.admin!, maxDevices: "6" }));
      expect(self.status).toBe("success");
      // ... but cannot promote an Employee to Admin.
      const promote = await actions.updateUserAction({}, form({ userId: userIds["e2e-target"]!, displayName: "e2e-target", roleId: role.admin!, maxDevices: "6" }));
      expect(promote.status).toBe("error");
    });

    it("record toggles: Agents Create / IDs Create / Company edit are enforced per company and capped by the role", async () => {
      await as(superId);
      await newUser("e2e-rec-mgr", "manager", { [companyA]: on("entries_view", "agents_create", "identifiers_edit", "company_edit"), [companyB]: on("entries_view") });
      await newUser("e2e-rec-emp", "employee", { [companyA]: on(...ALL) });
      const agentActions = await import("@/app/(app)/agents/actions");
      const agent = (name: string, companyId: string) => agentActions.createAgentAction({}, form({ name, phone: "", email: "", companyId, openingBalance: "0" }));
      await as(userIds["e2e-rec-mgr"]!);
      expect((await agent("E2E-REC-AG1", companyA)).status).toBe("success");
      await expect(agent("E2E-REC-AG2", companyB)).rejects.toThrow("FORBIDDEN");
      // Not granted: Agents Edit (assign / deactivate) on A, IDs Create on A.
      expect(await perms.hasCompanyCapability(companyA, "agents_edit")).toBe(false);
      expect(await perms.hasCompanyCapability(companyA, "identifiers_create")).toBe(false);
      expect(await perms.hasCompanyCapability(companyA, "identifiers_edit")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "company_edit")).toBe(true);
      expect(await perms.hasCompanyCapability(companyB, "company_edit")).toBe(false);
      expect(await perms.companyIdsWithCapability("agents_create")).toEqual([companyA]);
      // The Employee role now allows creating agents (and IDs) with a Full grant; it still never gets company edit or expense create, but may delete expenses.
      await as(userIds["e2e-rec-emp"]!);
      expect(await perms.hasCompanyCapability(companyA, "agents_create")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "agents_edit")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "identifiers_create")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "identifiers_edit")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "company_edit")).toBe(false);
      expect(await perms.hasCompanyCapability(companyA, "expenses_delete")).toBe(true);
      expect(await perms.hasCompanyCapability(companyA, "expenses_create")).toBe(false);
      expect((await agent("E2E-REC-AG3", companyA)).status).toBe("success");
      await expect(agent("E2E-REC-AG4", companyB)).rejects.toThrow("FORBIDDEN"); // no grant on B
    });

    it("expense create / edit / delete follow their own toggles (view needed), and old rows' Entries delete still covers expense deletes", async () => {
      const expenseActions = await import("@/app/(app)/expenses/actions");
      await as(superId);
      await newUser("e2e-exp-mgr", "manager", { [companyA]: on("entries_view", "expenses_create"), [companyB]: on("entries_view", "expenses_create", "expenses_edit", "expenses_delete") });
      await as(userIds["e2e-exp-mgr"]!);
      const create = (companyId: string, category: string) => expenseActions.createExpenseAction({}, form({ companyId, amount: "10", category, remarks: "" }));
      expect((await create(companyA, "E2E-EXP-A")).status).toBe("success");
      expect((await create(companyB, "E2E-EXP-B")).status).toBe("success");
      const onA = await prisma.expense.findFirstOrThrow({ where: { companyId: companyA, category: "E2E-EXP-A" } });
      const onB = await prisma.expense.findFirstOrThrow({ where: { companyId: companyB, category: "E2E-EXP-B" } });
      await expect(expenseActions.deleteExpenseAction({}, form({ expenseId: onA.id }))).rejects.toThrow("FORBIDDEN");
      await expect(expenseActions.updateExpenseAction({}, form({ expenseId: onA.id, amount: "11", category: "E2E-EXP-A", remarks: "" }))).rejects.toThrow("FORBIDDEN");
      expect((await expenseActions.deleteExpenseAction({}, form({ expenseId: onB.id }))).status).toBe("success");
      // A custom row saved before the expense toggles existed: Entries delete meant expense delete.
      await prisma.companyAccess.update({ where: { userId_companyId: { userId: userIds["e2e-exp-mgr"]!, companyId: companyA } }, data: { level: "READ", permissions: { entries_view: true, entries_delete: true } } });
      expect(await perms.hasCompanyCapability(companyA, "expenses_delete")).toBe(true);
      expect((await expenseActions.deleteExpenseAction({}, form({ expenseId: onA.id }))).status).toBe("success");
    });
  });

  it("SuperAdmin keeps full access to every company", async () => {
    await as(superId);
    expect(await perms.companyIdsWithCapability("entries_delete")).toBeNull();
    expect(await perms.companyScopeFor("settlements_view")).toEqual({});
    expect(await perms.hasCompanyCapability(companyB, "entries_delete")).toBe(true);
  });

  describe("user detail access tabs: in-place edits follow exactly the Edit form's rules", () => {
    const grantsOf = async (userId: string, companyId: string) => (await prisma.companyAccess.findUnique({ where: { userId_companyId: { userId, companyId } } }));
    it("SuperAdmin: saves per-company toggles clamped to the target's role ceiling; an action without its view is dropped; audited", async () => {
      const detail = await import("@/app/(app)/users/[userId]/actions");
      await newUser("e2e-tab-emp", "employee", { [companyB]: READ_ONLY });
      const target = userIds["e2e-tab-emp"]!;
      await as(superId);
      const result = await detail.updateUserCompanyGrantsAction({}, form({ userId: target, companyGrants: JSON.stringify({ [companyA]: on("entries_view", "entries_delete", "agents_create", "reports_view", "reports_send", "expenses_delete"), [companyB]: on("entries_create") }) }));
      expect(result.status).toBe("success");
      expect((await grantsOf(target, companyA))!.permissions).toMatchObject({ entries_view: true, entries_delete: true, agents_create: true, reports_send: true, expenses_delete: true });
      expect(await grantsOf(target, companyB)).toBeNull(); // entries_create without entries_view = nothing left = no row
      expect(await prisma.auditLog.count({ where: { action: "user.access.update", entityId: target } })).toBe(1);
      expect((await detail.updateUserCompanyGrantsAction({}, form({ userId: superId, companyGrants: "{}" }))).status).toBe("error");
    });

    it("Admin: only companies and toggles they hold; target's access elsewhere untouched; never another Admin; Employee has no users.update", async () => {
      const detail = await import("@/app/(app)/users/[userId]/actions");
      await newUser("e2e-tab-adm", "admin", { [companyA]: on("entries_view", "entries_create") });
      await newUser("e2e-tab-emp2", "employee", { [companyB]: READ_ONLY });
      await newUser("e2e-tab-adm2", "admin", {});
      const target = userIds["e2e-tab-emp2"]!;
      await as(userIds["e2e-tab-adm"]!);
      expect((await detail.updateUserCompanyGrantsAction({}, form({ userId: target, companyGrants: JSON.stringify({ [companyB]: on("entries_view") }) }))).status).toBe("error");
      expect((await detail.updateUserCompanyGrantsAction({}, form({ userId: target, companyGrants: JSON.stringify({ [companyA]: on("entries_view", "entries_delete") }) }))).status).toBe("error");
      expect((await detail.updateUserCompanyGrantsAction({}, form({ userId: target, companyGrants: JSON.stringify({ [companyA]: on("entries_view", "entries_create") }) }))).status).toBe("success");
      expect((await grantsOf(target, companyA))!.permissions).toMatchObject({ entries_view: true, entries_create: true });
      expect((await grantsOf(target, companyB))!.level).toBe("READ"); // outside the Admin's scope: kept
      await expect(detail.updateUserCompanyGrantsAction({}, form({ userId: userIds["e2e-tab-adm2"]!, companyGrants: JSON.stringify({ [companyA]: on("entries_view") }) }))).rejects.toThrow("FORBIDDEN");
      await expect(detail.updateUserLimitsAction({}, form({ userId: userIds["e2e-tab-adm2"]!, maxDevices: "3" }))).rejects.toThrow("FORBIDDEN");
      await as(userIds["e2e-emp-full"]!);
      await expect(detail.updateUserCompanyGrantsAction({}, form({ userId: target, companyGrants: "{}" }))).rejects.toThrow("FORBIDDEN");
    });

    it("device limit 1-10 and expiry, same validation as the Edit form; audited", async () => {
      const detail = await import("@/app/(app)/users/[userId]/actions");
      const target = userIds["e2e-tab-emp"]!;
      await as(superId);
      expect((await detail.updateUserLimitsAction({}, form({ userId: target, maxDevices: "11" }))).status).toBe("error");
      expect((await detail.updateUserLimitsAction({}, form({ userId: target, maxDevices: "0" }))).status).toBe("error");
      expect((await detail.updateUserLimitsAction({}, form({ userId: target, maxDevices: "3", expiresAt: "2030-01-31" }))).status).toBe("success");
      const user = await prisma.user.findUniqueOrThrow({ where: { id: target } });
      expect(user.maxDevices).toBe(3);
      expect(user.expiresAt?.toISOString().slice(0, 10)).toBe("2030-01-31");
      expect((await detail.updateUserLimitsAction({}, form({ userId: target, maxDevices: "6", expiresAt: "" }))).status).toBe("success");
      expect((await prisma.user.findUniqueOrThrow({ where: { id: target } })).expiresAt).toBeNull();
    });
  });
});
