import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { CAPABILITY_KEYS } from "./company-grants";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

/**
 * Per-user create rights ("Can create companies / sites / upline groups") on a throw-away Postgres (migrations + the real seed), through the REAL
 * permission helpers and server actions. Only the session and Next's helpers are faked.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  forbidden: () => { throw new Error("FORBIDDEN"); },
  unauthorized: () => { throw new Error("UNAUTHORIZED"); },
  notFound: () => { throw new Error("NOTFOUND"); },
  redirect: () => { throw new Error("REDIRECT"); },
}));
vi.mock("@/lib/db", () => ({ get db() { return (globalThis as { __createRightsDb?: PrismaClient }).__createRightsDb; } }));
type SessionShape = { userId: string; user: { roles: { roleId: string; role: { key: string } }[]; permissionOverrides: { effect: "GRANT" | "DENY"; permission: { key: string } }[] } };
let session: SessionShape | null = null;
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => { if (!session) throw new Error("UNAUTHORIZED"); return session; } }));

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
const PRISMA = join(process.cwd(), "node_modules/.bin/prisma");
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; } server.close(() => resolve(address.port)); }); server.on("error", reject); });
}


const CK = "companies.create", SK = "sites.create", GK = "upline_groups.create", SR = "sites.read", GR = "upline_groups.read", SU = "sites.update", GU = "upline_groups.update";

describe("per-user create rights: Can create companies / sites / upline groups", () => {
  let workdir = "";
  let started = false;
  let prisma: PrismaClient;
  const role: Record<string, string> = {};
  let superId = "";
  const ids: Record<string, string> = {};
  let users: typeof import("@/app/(app)/users/actions");
  let detail: typeof import("@/app/(app)/users/[userId]/actions");
  let companies: typeof import("@/app/(app)/companies/actions");
  let workspace: typeof import("@/app/(app)/companies/[companyId]/actions");
  let sites: typeof import("@/app/(app)/sites/actions");

  const as = async (userId: string) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { roles: { include: { role: true } }, permissionOverrides: { include: { permission: { select: { key: true } } } } } });
    session = { userId, user: { roles: user.roles.map((row) => ({ roleId: row.roleId, role: { key: row.role.key } })), permissionOverrides: user.permissionOverrides.map((row) => ({ effect: row.effect, permission: { key: row.permission.key } })) } };
  };
  const form = (values: Record<string, string | string[]>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) for (const item of Array.isArray(value) ? value : [value]) data.append(key, item); return data; };
  const newUser = async (name: string, roleKey: string, createRights: string[] | null, companyGrants: Record<string, Record<string, boolean>> = {}) => {
    await as(superId);
    const result = await users.createUserAction({}, form({ username: name, displayName: name, password: "e2etest1", roleId: role[roleKey]!, maxDevices: "6", companyGrants: JSON.stringify(companyGrants), ...(createRights ? { createRightsPresent: "1", createRights } : {}) }));
    expect(result).toMatchObject({ status: "success" });
    ids[name] = (await prisma.user.findUniqueOrThrow({ where: { username: name } })).id;
  };
  const stored = async (name: string) => (await prisma.userPermissionOverride.findMany({ where: { userId: ids[name]! }, select: { effect: true, permission: { select: { key: true } } } })).map((row) => `${row.effect}:${row.permission.key}`).sort();
  const sorted = (...items: string[]) => items.sort();
  const company = (name: string) => companies.createCompanyAction({}, form({ name, companyType: "SELF" }));
  const group = (name: string, companyId?: string) => workspace.createUplineGroupAction({}, form({ name, ...(companyId ? { companyId } : {}) }));
  const site = (name: string, uplineGroupId?: string) => sites.createSiteAction({}, form({ name, uplinePercentage: "10", ...(uplineGroupId ? { uplineGroupId } : {}) }));
  // Every company toggle on: clamped to the role ceiling this is the "Full access" row (level FULL) for an Employee too.
  const FULL = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, true]));

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-createrights-pg-"));
    process.env.MAIBOOK_STORAGE_DIR = join(workdir, "storage");
    const port = await freePort();
    execFileSync(join(PG_BIN, "initdb"), ["-D", join(workdir, "data"), "--auth=trust", "--no-sync", "-U", "box", "--locale=C"], { stdio: "pipe" });
    execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-l", join(workdir, "log"), "-o", `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`, "-w", "start"], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "rights"], { stdio: "pipe" });
    const url = `postgresql://box@127.0.0.1:${port}/rights`;
    const env = { ...process.env, DATABASE_URL: url, SEED_SUPERADMIN_USERNAME: "e2e-super", SEED_SUPERADMIN_PASSWORD: "Str0ng!Passw0rd#1", PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` };
    execFileSync(PRISMA, ["migrate", "deploy"], { cwd: process.cwd(), env, stdio: "pipe" });
    execFileSync(TSX, ["prisma/seed.ts"], { cwd: process.cwd(), env, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    (globalThis as { __createRightsDb?: PrismaClient }).__createRightsDb = prisma;
    for (const row of await prisma.role.findMany()) role[row.key] = row.id;
    superId = (await prisma.user.findUniqueOrThrow({ where: { username: "e2e-super" } })).id;
    users = await import("@/app/(app)/users/actions");
    detail = await import("@/app/(app)/users/[userId]/actions");
    companies = await import("@/app/(app)/companies/actions");
    workspace = await import("@/app/(app)/companies/[companyId]/actions");
    sites = await import("@/app/(app)/sites/actions");
    for (const name of ["A", "B"]) ids[`co${name}`] = (await prisma.company.create({ data: { name: `E2E-RIGHTS-${name}`, normalizedName: `e2e-rights-${name}`.toLowerCase(), slug: `e2e-rights-${name}`.toLowerCase() } })).id;
    ids.grpB = (await prisma.uplineGroup.create({ data: { name: "E2E-GRP-B", normalizedName: "e2e-grp-b", companyId: ids.coB! } })).id;
    ids.grpNull = (await prisma.uplineGroup.create({ data: { name: "E2E-GRP-NULL", normalizedName: "e2e-grp-null" } })).id;
    // Employees: A has none of the toggles (an "existing employee"), one per toggle, one with all three; all have FULL on company A.
    await newUser("e2e-plain", "employee", null, { [ids.coA!]: FULL });
    await newUser("e2e-co", "employee", [CK], { [ids.coA!]: FULL });
    await newUser("e2e-site", "employee", [SK, SR], { [ids.coA!]: FULL });
    await newUser("e2e-grp", "employee", [GK, GR], { [ids.coA!]: FULL });
    await newUser("e2e-all", "employee", [CK, SK, SR, GK, GR], { [ids.coA!]: FULL });
    await newUser("e2e-mgr", "manager", null, { [ids.coA!]: FULL });
    await newUser("e2e-admin", "admin", null);
    ids.grpA = (await prisma.uplineGroup.create({ data: { name: "E2E-GRP-A", normalizedName: "e2e-grp-a", companyId: ids.coA! } })).id;
    // Employees need an assignment (plus the access toggle) to see or create inside a group.
    for (const name of ["e2e-site", "e2e-grp", "e2e-all"]) {
      await prisma.userUplineGroupAccess.create({ data: { userId: ids[name]!, groupId: ids.grpA!, level: "FULL" } });
    }

  }, 240_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (started) { try { execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "immediate", "stop"], { stdio: "pipe" }); } catch { /* already stopped */ } }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  });

  it("the create toggles are stored as personal GRANT overrides, one per ticked box, and audited", async () => {
    expect(await stored("e2e-plain")).toEqual([]);
    expect(await stored("e2e-co")).toEqual([`GRANT:${CK}`]);
    expect(await stored("e2e-site")).toEqual(sorted(`GRANT:${SK}`, `GRANT:${SR}`));
    expect(await stored("e2e-grp")).toEqual(sorted(`GRANT:${GK}`, `GRANT:${GR}`));
    expect(await stored("e2e-all")).toEqual(sorted(`GRANT:${CK}`, `GRANT:${GK}`, `GRANT:${GR}`, `GRANT:${SK}`, `GRANT:${SR}`));
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.create", entityId: ids["e2e-all"] } });
    expect((audit.newValues as { createRights: string[] }).createRights.sort()).toEqual([CK, SK, SR, GK, GR].sort());
  });

  it("Manager and Admin hold the rights through the role: nothing is stored for them, even when the boxes are ticked", async () => {
    await newUser("e2e-mgr-ticked", "manager", [CK, SK, GK]);
    expect(await stored("e2e-mgr-ticked")).toEqual([]);
    expect(await stored("e2e-mgr")).toEqual([]);
    for (const name of ["e2e-mgr", "e2e-admin"]) {
      await as(ids[name]!);
      expect(await company(`E2E-ROLE-CO-${name}`)).toMatchObject({ status: "success" });
      expect(await group(`E2E-ROLE-GRP-${name}`)).toMatchObject({ status: "success" });
      expect(await site(`E2E-ROLE-SITE-${name}`)).toMatchObject({ status: "success" });
    }
  });

  it("an existing employee without the toggles can create nothing (defaults off), on every path", async () => {
    await as(ids["e2e-plain"]!);
    await expect(company("E2E-NOPE-CO")).rejects.toThrow("FORBIDDEN");
    await expect(group("E2E-NOPE-GRP", ids.coA)).rejects.toThrow("FORBIDDEN");
    await expect(site("E2E-NOPE-SITE", ids.grpA)).rejects.toThrow("FORBIDDEN");
    expect(await prisma.company.count({ where: { name: "E2E-NOPE-CO" } })).toBe(0);
    expect(await prisma.uplineGroup.count({ where: { name: "E2E-NOPE-GRP" } })).toBe(0);
    expect(await prisma.site.count({ where: { name: "E2E-NOPE-SITE" } })).toBe(0);
  });

  it("Can create companies: succeeds only with the toggle, and the creator gets FULL access to the new company; it grants nothing else", async () => {
    await as(ids["e2e-co"]!);
    expect(await company("E2E-TOG-CO")).toMatchObject({ status: "success" });
    const created = await prisma.company.findFirstOrThrow({ where: { name: "E2E-TOG-CO" } });
    expect(await prisma.companyAccess.findFirst({ where: { userId: ids["e2e-co"], companyId: created.id } })).toMatchObject({ level: "FULL" });
    await expect(group("E2E-TOG-X-GRP", ids.coA)).rejects.toThrow("FORBIDDEN");
    await expect(site("E2E-TOG-X-SITE", ids.grpA)).rejects.toThrow("FORBIDDEN");
    await as(ids["e2e-site"]!);
    await expect(company("E2E-TOG-X-CO")).rejects.toThrow("FORBIDDEN");
  });

  it("Can create upline groups: needs a company the user has FULL access on (or a new one); never an unscoped or foreign group", async () => {
    await as(ids["e2e-grp"]!);
    expect(await group("E2E-TOG-GRP-NOCO")).toMatchObject({ status: "error", message: "Pick one of your companies for the new group." });
    await expect(group("E2E-TOG-GRP-B", ids.coB)).rejects.toThrow("FORBIDDEN");
    expect(await group("E2E-TOG-GRP-A", ids.coA)).toMatchObject({ status: "success" });
    expect(await prisma.uplineGroup.findFirstOrThrow({ where: { name: "E2E-TOG-GRP-A" } })).toMatchObject({ companyId: ids.coA });
    expect(await prisma.uplineGroup.count({ where: { name: { in: ["E2E-TOG-GRP-NOCO", "E2E-TOG-GRP-B"] } } })).toBe(0);
    await expect(company("E2E-TOG-GRP-CO")).rejects.toThrow("FORBIDDEN");
    await expect(site("E2E-TOG-GRP-SITE", ids.grpA)).rejects.toThrow("FORBIDDEN");
  });

  it("Can create sites: the site must go into an upline group of a company the user has FULL access on", async () => {
    await as(ids["e2e-site"]!);
    expect(await site("E2E-TOG-SITE-NOGRP")).toMatchObject({ status: "error", message: "Pick an upline group of one of your companies for the new site." });
    await expect(site("E2E-TOG-SITE-B", ids.grpB)).rejects.toThrow("FORBIDDEN");
    await expect(site("E2E-TOG-SITE-NULL", ids.grpNull)).rejects.toThrow("FORBIDDEN");
    expect(await site("E2E-TOG-SITE-A", ids.grpA)).toMatchObject({ status: "success" });
    expect(await prisma.site.findFirstOrThrow({ where: { name: "E2E-TOG-SITE-A" } })).toMatchObject({ uplineGroupId: ids.grpA });
    expect(await prisma.site.count({ where: { name: { in: ["E2E-TOG-SITE-NOGRP", "E2E-TOG-SITE-B", "E2E-TOG-SITE-NULL"] } } })).toBe(0);
    await expect(group("E2E-TOG-SITE-GRP", ids.coA)).rejects.toThrow("FORBIDDEN");
  });

  it("an employee with all three can create all three; the company they just created works as the parent of a group and a site", async () => {
    await as(ids["e2e-all"]!);
    expect(await company("E2E-ALL-CO")).toMatchObject({ status: "success" });
    const created = await prisma.company.findFirstOrThrow({ where: { name: "E2E-ALL-CO" } });
    expect(await group("E2E-ALL-GRP", created.id)).toMatchObject({ status: "success" });
    const made = await prisma.uplineGroup.findFirstOrThrow({ where: { name: "E2E-ALL-GRP" } });
    expect(await site("E2E-ALL-SITE", made.id)).toMatchObject({ status: "success" });
  });

  it("the detail-page action switches rights on and off for one user, touching only the three keys, and audits both changes", async () => {
    await as(superId);
    await prisma.userPermissionOverride.create({ data: { userId: ids["e2e-plain"]!, effect: "GRANT", permissionId: (await prisma.permission.findFirstOrThrow({ where: { key: "reports.read" } })).id } });
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-plain"]!, createRights: [SK, SR, GK, GR] }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-plain")).toEqual(sorted(`GRANT:${GK}`, `GRANT:${GR}`, `GRANT:${SK}`, `GRANT:${SR}`, "GRANT:reports.read"));
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-plain"]!, createRights: [SK, SR] }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-plain")).toEqual(sorted(`GRANT:${SK}`, `GRANT:${SR}`, "GRANT:reports.read"));
    const audits = await prisma.auditLog.findMany({ where: { action: "user.create_rights.update", entityId: ids["e2e-plain"] }, orderBy: { createdAt: "asc" } });
    expect(audits.map((row) => (row.newValues as { createRights: string[] }).createRights)).toEqual([[GR, SK, SR, GK].sort(), [SK, SR].sort()]);
    expect((audits[1]!.oldValues as { createRights: string[] }).createRights.sort()).toEqual([GR, SK, SR, GK].sort());
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-plain"]! }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-plain")).toEqual(["GRANT:reports.read"]);
    await as(ids["e2e-plain"]!);
    await expect(site("E2E-OFF-SITE", ids.grpA)).rejects.toThrow("FORBIDDEN");
  });

  it("the Edit form: toggles are authoritative when present, and left alone when the form does not carry them", async () => {
    await as(superId);
    const base = (name: string) => ({ userId: ids[name]!, displayName: name, roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [ids.coA!]: FULL }) });
    expect(await users.updateUserAction({}, form(base("e2e-co")))).toMatchObject({ status: "success" });
    expect(await stored("e2e-co")).toEqual([`GRANT:${CK}`]);
    expect(await users.updateUserAction({}, form({ ...base("e2e-co"), createRightsPresent: "1", createRights: [SK, SR] }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-co")).toEqual(sorted(`GRANT:${SK}`, `GRANT:${SR}`));
    expect(await users.updateUserAction({}, form({ ...base("e2e-co"), createRightsPresent: "1" }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-co")).toEqual([]);
    expect((await prisma.auditLog.findMany({ where: { action: "user.update", entityId: ids["e2e-co"] }, orderBy: { createdAt: "asc" } })).map((row) => [...((row.newValues as { createRights: string[] }).createRights)].sort())).toEqual([[CK], [SK, SR].sort(), []]);
    // A role change to Manager: the role holds every right, so ticking them stores nothing.
    expect(await users.updateUserAction({}, form({ ...base("e2e-grp"), roleId: role.manager!, createRightsPresent: "1", createRights: [GK, SK] }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-grp")).toEqual([]);
  });

  it("an editor cannot grant a right they do not hold, and a Manager / Admin / SuperAdmin target is protected as before", async () => {
    // An employee who may edit users and holds only "Can create companies".
    await newUser("e2e-editor", "employee", [CK]);
    for (const key of ["users.read", "users.update"]) await prisma.userPermissionOverride.create({ data: { userId: ids["e2e-editor"]!, effect: "GRANT", permissionId: (await prisma.permission.findFirstOrThrow({ where: { key } })).id } });
    await as(ids["e2e-editor"]!);
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-plain"]!, createRights: [SK] }))).toEqual({ status: "error", message: "You cannot grant a permission you do not have." });
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-plain"]!, createRights: [CK] }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-plain")).toEqual(sorted(`GRANT:${CK}`, "GRANT:reports.read"));
    const edit = await users.updateUserAction({}, form({ userId: ids["e2e-plain"]!, displayName: "e2e-plain", roleId: role.employee!, maxDevices: "6", createRightsPresent: "1", createRights: [CK, GK] }));
    expect(edit).toEqual({ status: "error", message: "You cannot grant a permission you do not have." });
    await expect(detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-admin"]!, createRights: [CK] }))).rejects.toThrow("FORBIDDEN");
    await as(superId);
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: superId, createRights: [CK] }))).toMatchObject({ status: "error" });
    // Rights the editor does not hold are carried through untouched when someone else edits the user.
    await as(ids["e2e-editor"]!);
    await prisma.userPermissionOverride.create({ data: { userId: ids["e2e-plain"]!, effect: "GRANT", permissionId: (await prisma.permission.findFirstOrThrow({ where: { key: GK } })).id } });
    expect(await detail.updateUserCreateRightsAction({}, form({ userId: ids["e2e-plain"]!, createRights: [CK, GK] }))).toMatchObject({ status: "success" });
    expect(await stored("e2e-plain")).toContain(`GRANT:${GK}`);
  });
  it("existing employees default to no site/group assignments; without an assignment the site is invisible even with access on", async () => {
    await as(ids["e2e-co"]!);
    expect(await prisma.userSiteAccess.count({ where: { userId: ids["e2e-co"] } })).toBe(0);
    await prisma.userPermissionOverride.create({ data: { userId: ids["e2e-co"]!, effect: "GRANT", permissionId: (await prisma.permission.findFirstOrThrow({ where: { key: SR } })).id } });
    await as(ids["e2e-co"]!);
    await expect(sites.createSiteAction({}, form({ name: "E2E-NO-ASSIGN", uplinePercentage: "5", uplineGroupId: ids.grpA! }))).rejects.toThrow("FORBIDDEN");
    expect(await prisma.site.count({ where: { name: "E2E-NO-ASSIGN" } })).toBe(0);
  });

  it("FULL assignment plus create/manage lets the employee create and edit; READ-ONLY is view only; creating grants a FULL assignment automatically", async () => {
    await as(superId);
    await newUser("e2e-assign", "employee", [SR, SK, SU, GR, GK, GU], { [ids.coA!]: FULL });
    await prisma.userUplineGroupAccess.create({ data: { userId: ids["e2e-assign"]!, groupId: ids.grpA!, level: "FULL" } });
    await as(ids["e2e-assign"]!);
    expect(await sites.createSiteAction({}, form({ name: "E2E-ASSIGN-SITE", uplinePercentage: "5", uplineGroupId: ids.grpA! }))).toMatchObject({ status: "success" });
    const created = await prisma.site.findFirstOrThrow({ where: { name: "E2E-ASSIGN-SITE" } });
    expect(await prisma.userSiteAccess.findFirstOrThrow({ where: { userId: ids["e2e-assign"], siteId: created.id } })).toMatchObject({ level: "FULL" });
    expect(await sites.updateSiteAction({}, form({ siteId: created.id, name: "E2E-ASSIGN-SITE", uplinePercentage: "8" }))).toMatchObject({ status: "success" });
    // Read-only assignment: view ok, write refused.
    const readOnly = await prisma.site.create({ data: { name: "E2E-ASSIGN-RO", normalizedName: "e2e-assign-ro", uplinePercentage: 1, uplineGroupId: ids.grpA! } });
    await prisma.userSiteAccess.create({ data: { userId: ids["e2e-assign"]!, siteId: readOnly.id, level: "READ" } });
    await as(ids["e2e-assign"]!);
    const vis = await import("@/lib/auth/site-group-access");
    expect(await vis.canSeeSite(readOnly.id)).toBe(true);
    expect(await vis.canWriteSite(readOnly.id)).toBe(false);
    await expect(sites.updateSiteAction({}, form({ siteId: readOnly.id, name: "E2E-ASSIGN-RO-X", uplinePercentage: "2" }))).rejects.toThrow("FORBIDDEN");
    expect((await prisma.site.findUniqueOrThrow({ where: { id: readOnly.id } })).name).toBe("E2E-ASSIGN-RO");
  });

  it("the detail-page assignment action stores FULL / READ and is audited; unassigning never deletes the site", async () => {
    await as(superId);
    const target = ids["e2e-assign"]!;
    const siteId = (await prisma.site.findFirstOrThrow({ where: { name: "E2E-ASSIGN-RO" } })).id;
    expect(await detail.updateUserAssignmentsAction({}, form({ userId: target, assignmentsPresent: "1", siteAssignments: JSON.stringify({ [siteId]: "FULL" }), groupAssignments: JSON.stringify({ [ids.grpA!]: "READ" }) }))).toMatchObject({ status: "success" });
    expect(await prisma.userSiteAccess.findFirstOrThrow({ where: { userId: target, siteId } })).toMatchObject({ level: "FULL" });
    expect(await prisma.userUplineGroupAccess.findFirstOrThrow({ where: { userId: target, groupId: ids.grpA! } })).toMatchObject({ level: "READ" });
    expect(await detail.updateUserAssignmentsAction({}, form({ userId: target, assignmentsPresent: "1", siteAssignments: JSON.stringify({}), groupAssignments: JSON.stringify({}) }))).toMatchObject({ status: "success" });
    expect(await prisma.userSiteAccess.count({ where: { userId: target } })).toBe(0);
    expect(await prisma.site.count({ where: { id: siteId } })).toBe(1);
    const audit = await prisma.auditLog.findFirstOrThrow({ where: { action: "user.assignments.update", entityId: target }, orderBy: { createdAt: "desc" } });
    expect((audit.newValues as { siteAssignments: Record<string, string> }).siteAssignments).toEqual({});
  });

});
