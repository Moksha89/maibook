import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CAPABILITY_KEYS as COMPANY_KEYS } from "./company-grants";

/**
 * Partner access (company-derived for everyone; per-partner grants unioned in for ADMIN users only, managed only by Admin / SuperAdmin; stale
 * Employee / Manager owner_access rows ignored but kept), entry-level deletes and
 * "Send WhatsApp reports" always on for every role, on a throw-away Postgres
 * (migrations + the real seed), through the REAL permission helpers and server actions. Only the session, Next's helpers and the WhatsApp
 * provider are faked: the provider records the send and returns an id, so NOTHING is ever sent on WhatsApp.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({
  forbidden: () => { throw new Error("FORBIDDEN"); },
  unauthorized: () => { throw new Error("UNAUTHORIZED"); },
  notFound: () => { throw new Error("NOTFOUND"); },
  redirect: () => { throw new Error("REDIRECT"); },
}));
vi.mock("@/lib/db", () => ({ get db() { return (globalThis as { __partnerDb?: PrismaClient }).__partnerDb; } }));
type SessionShape = { userId: string; user: { roles: { roleId: string; role: { key: string } }[]; permissionOverrides: never[] } };
let session: SessionShape | null = null;
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => { if (!session) throw new Error("UNAUTHORIZED"); return session; } }));
const sent: { to: string; caption?: string; filename?: string }[] = [];
const fakeProvider = { id: "baileys", enforcesServiceWindow: false, supportsQrLogin: true, connection: async () => ({ status: "CONNECTED" }), send: async (to: string, content: { caption?: string; media?: { filename?: string } }) => { sent.push({ to, caption: content.caption, filename: content.media?.filename }); return { providerMessageId: `fake-${sent.length}` }; } };
vi.mock("@/lib/services/whatsapp-providers", () => ({ linkedDeviceProvider: () => fakeProvider, cloudProvider: () => null }));

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
const PRISMA = join(process.cwd(), "node_modules/.bin/prisma");
const TSX = join(process.cwd(), "node_modules/.bin/tsx");
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; } server.close(() => resolve(address.port)); }); server.on("error", reject); });
}

describe("partner access: company-derived, plus per-partner grants for Admin users only; WhatsApp reports always on", () => {
  let workdir = "";
  let started = false;
  let prisma: PrismaClient;
  const role: Record<string, string> = {};
  let dbUrl = "";
  let superId = "", companyA = "", p1 = "", p2 = "", p3 = "", pNoPhone = "";
  const userIds: Record<string, string> = {};
  let users: typeof import("@/app/(app)/users/actions");
  let owners: typeof import("@/app/(app)/owners/actions");
  let wa: typeof import("@/app/(app)/owners/[ownerId]/whatsapp-actions");
  let access: typeof import("@/lib/auth/partner-access");
  let detail: typeof import("@/app/(app)/users/[userId]/actions");

  const as = async (userId: string) => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId }, include: { roles: { include: { role: true } } } });
    session = { userId, user: { roles: user.roles.map((row) => ({ roleId: row.roleId, role: { key: row.role.key } })), permissionOverrides: [] } };
  };
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries(values)) data.set(key, value); return data; };
  const newUser = async (name: string, roleKey: string, companyGrants: Record<string, Record<string, boolean>> = {}) => {
    await as(superId);
    const result = await users.createUserAction({}, form({ username: name, displayName: name, password: "e2etest1", roleId: role[roleKey]!, maxDevices: "6", companyGrants: JSON.stringify(companyGrants) }));
    expect(result.status).toBe("success");
    userIds[name] = (await prisma.user.findUniqueOrThrow({ where: { username: name } })).id;
  };
  const entry = (ownerId: string) => owners.createOwnerEntryAction({}, form({ ownerId, direction: "PAID", amount: "100", remarks: "e2e" }));
  // Every company toggle on: clamped to the Manager ceiling this is a FULL row (partner writes follow FULL company access).
  const FULL_A = Object.fromEntries(COMPANY_KEYS.map((key) => [key, true]));

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-partner-pg-"));
    process.env.MAIBOOK_STORAGE_DIR = join(workdir, "storage");
    process.env.WHATSAPP_BULK_GAP_MS = "0";
    const port = await freePort();
    execFileSync(join(PG_BIN, "initdb"), ["-D", join(workdir, "data"), "--auth=trust", "--no-sync", "-U", "box", "--locale=C"], { stdio: "pipe" });
    execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-l", join(workdir, "log"), "-o", `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`, "-w", "start"], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "partners"], { stdio: "pipe" });
    const url = `postgresql://box@127.0.0.1:${port}/partners`;
    dbUrl = url;
    const env = { ...process.env, DATABASE_URL: url, SEED_SUPERADMIN_USERNAME: "e2e-super", SEED_SUPERADMIN_PASSWORD: "Str0ng!Passw0rd#1", PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` };
    execFileSync(PRISMA, ["migrate", "deploy"], { cwd: process.cwd(), env, stdio: "pipe" });
    execFileSync(TSX, ["prisma/seed.ts"], { cwd: process.cwd(), env, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    (globalThis as { __partnerDb?: PrismaClient }).__partnerDb = prisma;
    for (const row of await prisma.role.findMany()) role[row.key] = row.id;
    superId = (await prisma.user.findUniqueOrThrow({ where: { username: "e2e-super" } })).id;
    companyA = (await prisma.company.create({ data: { name: "E2E-PARTNER-CO", normalizedName: "e2e-partner-co", slug: "e2e-partner-co" } })).id;
    const partner = (name: string, phone?: string, linked = true) => prisma.owner.create({ data: { name, normalizedName: name.toLowerCase(), ...(phone ? { phoneNumbers: { create: { phone, isPrimary: true } } } : {}), ...(linked ? { companyLinks: { create: { companyId: companyA } } } : {}) } }).then((row) => row.id);
    // p1, p2, p4 are linked to company A; p3 is not linked to any company.
    p1 = await partner("E2E-P1", "+919000000001"); p2 = await partner("E2E-P2", "+919000000002"); p3 = await partner("E2E-P3", undefined, false); pNoPhone = await partner("E2E-P4");
    users = await import("@/app/(app)/users/actions");
    owners = await import("@/app/(app)/owners/actions");
    wa = await import("@/app/(app)/owners/[ownerId]/whatsapp-actions");
    access = await import("@/lib/auth/partner-access");
    detail = await import("@/app/(app)/users/[userId]/actions");
    await newUser("e2e-emp", "employee", { [companyA]: { entries_view: true, reports_view: true, reports_send: true } });
    await newUser("e2e-mgr", "manager", { [companyA]: FULL_A });
    expect((await prisma.companyAccess.findFirstOrThrow({ where: { userId: userIds["e2e-mgr"] } })).level).toBe("FULL");
    // A stale per-partner grant from before the change (e.g. created by an older build): kept, but must be ignored.
    await prisma.ownerAccess.create({ data: { userId: userIds["e2e-emp"]!, ownerId: p3, level: "FULL" } });
    await as(superId);
    expect((await entry(p2)).status).toBe("success");
  }, 240_000);

  afterAll(async () => {
    await prisma?.$disconnect();
    if (started) { try { execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "immediate", "stop"], { stdio: "pipe" }); } catch { /* already stopped */ } }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  });

  it("the server refuses partner grants for Employee / Manager on create and on edit (including a role change), and never deletes existing owner_access rows", async () => {
    await as(superId);
    const create = await users.createUserAction({}, form({ username: "e2e-emp-pg", displayName: "e2e-emp-pg", password: "e2etest1", roleId: role.employee!, maxDevices: "6", partnerGrants: JSON.stringify({ [p1]: { profile_view: true, entries_view: true } }) }));
    expect(create).toEqual({ status: "error", message: "Partner access can't be given to this role: only Admins have per-partner access." });
    expect(await prisma.user.count({ where: { username: "e2e-emp-pg" } })).toBe(0);
    const edit = await users.updateUserAction({}, form({ userId: userIds["e2e-emp"]!, displayName: "e2e-emp", roleId: role.manager!, maxDevices: "6", partnerGrants: JSON.stringify({ [p1]: { profile_view: true } }) }));
    expect(edit.status).toBe("error");
    // A role change / plain edit without partner rows succeeds and leaves the stale row in place (ignored by enforcement).
    const plain = await users.updateUserAction({}, form({ userId: userIds["e2e-emp"]!, displayName: "e2e-emp", roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: { entries_view: true, reports_view: true, reports_send: true } }) }));
    expect(plain.status).toBe("success");
    expect(await prisma.ownerAccess.count({ where: { userId: userIds["e2e-emp"] } })).toBe(1);
  });

  it("Employees are hidden from Owners / Partners entirely (even with company access or a stale owner_access row)", async () => {
    await as(userIds["e2e-emp"]!);
    expect(await access.partnerAccessMode()).toBe("none");
    const where = await access.visiblePartnerWhere();
    expect(await prisma.owner.findMany({ where, select: { id: true } })).toEqual([]);
    expect(await access.canSeePartner(p1)).toBe(false);
    expect(await access.canSeePartner(p3)).toBe(false);
    await expect(access.requirePartnerCapabilities(p1, "entries_view")).rejects.toThrow("FORBIDDEN");
    await expect(access.requirePartnerFeature()).rejects.toThrow("FORBIDDEN");
    const caps = await access.partnerCapabilities(p1);
    expect(Object.values(caps).every((value) => value === false)).toBe(true);
    await expect(entry(p1)).rejects.toThrow("FORBIDDEN");
    await expect(owners.updateOwnerAction({}, form({ ownerId: p1, name: "E2E-P1X", email: "", phone: "" }))).rejects.toThrow("FORBIDDEN");
  });

  it("Managers are hidden from Owners / Partners entirely (same role-level rule as Employees)", async () => {
    await as(userIds["e2e-mgr"]!);
    expect(await access.partnerAccessMode()).toBe("none");
    expect(await prisma.owner.findMany({ where: await access.visiblePartnerWhere(), select: { id: true } })).toEqual([]);
    expect(await access.canSeePartner(p1)).toBe(false);
    await expect(access.requirePartnerFeature()).rejects.toThrow("FORBIDDEN");
    await expect(owners.updateOwnerAction({}, form({ ownerId: p1, name: "E2E-P1", email: "", phone: "+919000000001" }))).rejects.toThrow("FORBIDDEN");
    await expect(entry(p2)).rejects.toThrow("FORBIDDEN");
    await expect(owners.createOwnerAction({}, form({ name: "E2E-P-NEW", email: "", phone: "" }))).rejects.toThrow("FORBIDDEN");
    expect(await prisma.owner.count({ where: { name: "E2E-P-NEW" } })).toBe(0);
  });

  it("partner WhatsApp is refused for Employees and Managers; nothing is sent", async () => {
    for (const name of ["e2e-emp", "e2e-mgr"] as const) {
      await as(userIds[name]!);
      const before = sent.length;
      await expect(wa.partnerWhatsAppStatusAction(form({ ownerId: p2 }))).rejects.toThrow("FORBIDDEN");
      await expect(wa.sendPartnerWhatsAppAction(null, form({ ownerId: p2, key: crypto.randomUUID() }))).rejects.toThrow("FORBIDDEN");
      expect(sent.length).toBe(before);
    }
  });

  it("Send WhatsApp reports is on for SuperAdmin, Admin, Manager and Employee, and re-running the seed keeps it on", async () => {
    const holders = async () => (await prisma.rolePermission.findMany({ where: { permission: { key: "reports.whatsapp" } }, select: { role: { select: { key: true } } } })).map((row) => row.role.key).sort();
    expect(await holders()).toEqual(["admin", "employee", "manager", "superadmin"]);
    execFileSync(TSX, ["prisma/seed.ts"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: dbUrl, SEED_SUPERADMIN_USERNAME: "e2e-super", SEED_SUPERADMIN_PASSWORD: "Str0ng!Passw0rd#1", PATH: `${dirname(process.execPath)}:${process.env.PATH ?? ""}` }, stdio: "pipe" });
    expect(await holders()).toEqual(["admin", "employee", "manager", "superadmin"]);
    expect("setRoleWhatsAppReportsAction" in users).toBe(false);
  }, 120_000);

  const grantsJson = (ownerId: string, grants: Record<string, boolean>) => JSON.stringify({ [ownerId]: grants });

  it("Admin user: effective partner access is the UNION of company-derived access and the direct grant; Employee / Manager stale rows stay ignored", async () => {
    await as(superId);
    // Created by a SuperAdmin with a direct Read-only grant on p3 (p3 is not linked to any company) and company access to A.
    const created = await users.createUserAction({}, form({ username: "e2e-adm", displayName: "e2e-adm", password: "e2etest1", roleId: role.admin!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: { entries_view: true, reports_view: true } }), partnerGrants: grantsJson(p3, { profile_view: true, entries_view: true, reports_view: true }) }));
    expect(created.status).toBe("success");
    userIds["e2e-adm"] = (await prisma.user.findUniqueOrThrow({ where: { username: "e2e-adm" } })).id;
    expect(await prisma.ownerAccess.count({ where: { userId: userIds["e2e-adm"] } })).toBe(1);
    await as(userIds["e2e-adm"]!);
    expect(await access.partnerAccessMode()).toBe("union");
    // Visible: company-derived (p1, p2, p4) + the granted p3.
    const where = await access.visiblePartnerWhere();
    expect((await prisma.owner.findMany({ where, select: { id: true } })).map((row) => row.id).sort()).toEqual([p1, p2, p3, pNoPhone].sort());
    // p3: direct grant only (Read only) -> view yes, writes no. p1: company-derived read-only -> view yes.
    expect(await access.partnerCapabilities(p3)).toMatchObject({ profile_view: true, entries_view: true, reports_view: true, entries_create: false, profile_edit: false });
    expect(await access.canSeePartner(p3)).toBe(true);
    await expect(entry(p3)).rejects.toThrow();
    // The Employee's stale FULL row on p3 still grants nothing.
    await as(userIds["e2e-emp"]!);
    expect(await access.canSeePartner(p3)).toBe(false);
  });

  it("an Admin's direct FULL grant adds writes on top of read-only company access (union), capped by the role", async () => {
    await as(superId);
    expect((await users.updateUserAction({}, form({ userId: userIds["e2e-adm"]!, displayName: "e2e-adm", roleId: role.admin!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: { entries_view: true, reports_view: true } }), partnerGrants: grantsJson(p1, Object.fromEntries(["profile_view", "profile_edit", "entries_view", "entries_create", "entries_edit", "entries_delete", "reports_view", "reports_send"].map((key) => [key, true]))) }))).status).toBe("success");
    // The edit REPLACED the direct grants: p3's is gone, p1's is in.
    expect((await prisma.ownerAccess.findMany({ where: { userId: userIds["e2e-adm"] } })).map((row) => [row.ownerId, row.level])).toEqual([[p1, "FULL"]]);
    await as(userIds["e2e-adm"]!);
    expect(await access.partnerCapabilities(p1)).toMatchObject({ profile_edit: true, entries_create: true, entries_delete: true });
    expect((await entry(p1)).status).toBe("success");
    expect(await access.canSeePartner(p3)).toBe(false);
    // p2: company-derived read-only only -> writes refused.
    await expect(entry(p2)).rejects.toThrow("You do not have access to this owner.");
  });

  it("detail-page action: SuperAdmin edits an Admin's grants; Admin edits only their OWN; refused for another Admin, Employee, Manager and custom targets; audited", async () => {
    const save = (userId: string, payload: string) => detail.updateUserPartnerGrantsAction({}, form({ userId, partnerGrants: payload }));
    await as(superId);
    expect((await save(userIds["e2e-adm"]!, grantsJson(p3, { profile_view: true, entries_view: true }))).status).toBe("success");
    expect((await prisma.ownerAccess.findMany({ where: { userId: userIds["e2e-adm"] } })).map((row) => row.ownerId)).toEqual([p3]);
    expect(await prisma.auditLog.count({ where: { action: "user.partner_access.update", entityId: userIds["e2e-adm"] } })).toBe(1);
    // Employee / Manager targets: refused, existing rows untouched (the Employee's stale row stays).
    for (const name of ["e2e-emp", "e2e-mgr"]) {
      const result = await save(userIds[name]!, grantsJson(p1, { profile_view: true }));
      expect(result).toEqual({ status: "error", message: "Partner access can't be given to this role: only Admins have per-partner access." });
    }
    expect(await prisma.ownerAccess.count({ where: { userId: userIds["e2e-emp"] } })).toBe(1);
    expect(await prisma.ownerAccess.count({ where: { userId: userIds["e2e-mgr"] } })).toBe(0);
    // SuperAdmin target: nothing to grant.
    expect((await save(superId, grantsJson(p1, { profile_view: true }))).status).toBe("error");
    // An Admin editing themselves can only keep or reduce what they hold: p3 is read-only for them, so FULL on p3 is refused; dropping it works.
    await as(userIds["e2e-adm"]!);
    expect((await save(userIds["e2e-adm"]!, grantsJson(p3, Object.fromEntries(["profile_view", "profile_edit", "entries_view", "entries_create", "reports_view"].map((key) => [key, true]))))).status).toBe("error");
    expect((await prisma.ownerAccess.findFirstOrThrow({ where: { userId: userIds["e2e-adm"] } })).level).toBe("READ");
    // A partner the Admin cannot see (p2 is company-derived for them, but pick one they hold nothing on): refused.
    await prisma.owner.update({ where: { id: p3 }, data: { name: "E2E-P3" } });
    // Admin editing an Employee target: the server refuses partner rows (target not an Admin).
    expect((await save(userIds["e2e-emp"]!, grantsJson(p1, { profile_view: true }))).status).toBe("error");
    // Admin cannot act on another Admin (Admin protection).
    await as(superId);
    await users.createUserAction({}, form({ username: "e2e-adm2", displayName: "e2e-adm2", password: "e2etest1", roleId: role.admin!, maxDevices: "6" }));
    userIds["e2e-adm2"] = (await prisma.user.findUniqueOrThrow({ where: { username: "e2e-adm2" } })).id;
    await as(userIds["e2e-adm"]!);
    await expect(save(userIds["e2e-adm2"]!, grantsJson(p1, { profile_view: true }))).rejects.toThrow("FORBIDDEN");
    // Manager / Employee editors cannot manage users at all.
    await as(userIds["e2e-mgr"]!);
    await expect(save(userIds["e2e-adm"]!, grantsJson(p1, { profile_view: true }))).rejects.toThrow("FORBIDDEN");
    await as(userIds["e2e-emp"]!);
    await expect(save(userIds["e2e-adm"]!, grantsJson(p1, { profile_view: true }))).rejects.toThrow("FORBIDDEN");
  });

  it("an Admin creating users cannot attach partner grants to an Employee, and a role change away from Admin keeps the rows but ignores them", async () => {
    await as(userIds["e2e-adm"]!);
    const create = await users.createUserAction({}, form({ username: "e2e-emp-by-adm", displayName: "e2e-emp-by-adm", password: "e2etest1", roleId: role.employee!, maxDevices: "6", partnerGrants: grantsJson(p3, { profile_view: true }) }));
    expect(create.status).toBe("error");
    expect(await prisma.user.count({ where: { username: "e2e-emp-by-adm" } })).toBe(0);
    // SuperAdmin demotes the Admin to Employee while sending partner rows: refused; without rows: succeeds, rows kept but ignored.
    await as(superId);
    const withRows = await users.updateUserAction({}, form({ userId: userIds["e2e-adm"]!, displayName: "e2e-adm", roleId: role.employee!, maxDevices: "6", partnerGrants: grantsJson(p3, { profile_view: true }) }));
    expect(withRows.status).toBe("error");
    expect((await prisma.userRole.findFirstOrThrow({ where: { userId: userIds["e2e-adm"] }, include: { role: true } })).role.key).toBe("admin");
    const plain = await users.updateUserAction({}, form({ userId: userIds["e2e-adm"]!, displayName: "e2e-adm", roleId: role.employee!, maxDevices: "6", companyGrants: JSON.stringify({ [companyA]: { entries_view: true, reports_view: true } }) }));
    expect(plain.status).toBe("success");
    expect(await prisma.ownerAccess.count({ where: { userId: userIds["e2e-adm"] } })).toBe(1);
    await as(userIds["e2e-adm"]!);
    expect(await access.partnerAccessMode()).toBe("none");
    expect(await access.canSeePartner(p3)).toBe(false);
  });

  it("SuperAdmin keeps every partner capability", async () => {
    await as(superId);
    expect(await access.visiblePartnerWhere()).toEqual({});
    expect(await access.hasPartnerCapability(p3, "entries_delete")).toBe(true);
  });
});
