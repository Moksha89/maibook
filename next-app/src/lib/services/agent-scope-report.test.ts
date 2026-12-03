import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BaileysProvider, type BaileysDeps, type StoredConnection } from "@/lib/whatsapp/baileys/provider";
import { runSequential } from "./agent-scope-report";

/**
 * Agents module → WhatsApp reports (company row, ID row, Companies / IDs header icons), on a throw-away Postgres.
 * The bridge is a mock: nothing reaches WhatsApp.
 */
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/db", () => ({ get db() { return (globalThis as { __agentWaDb?: PrismaClient }).__agentWaDb; } }));

const perms = new Set<string>();
const access = new Set<string>();
let userId = "";
vi.mock("@/lib/auth/permissions", () => ({
  hasPermission: async (key: string) => perms.has(key),
  requirePermission: async (key: string) => { if (!perms.has(key)) throw new Error(`forbidden:${key}`); },
  requireCompanyAccess: async (companyId: string) => { if (!access.has(companyId)) throw new Error("forbidden:company"); },
  requireCompanyCapabilities: async (companyId: string) => { if (!access.has(companyId)) throw new Error("forbidden:company"); },
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({ userId, user: { roles: [] } }) }));

const sent: Parameters<BaileysDeps["send"]>[1][] = [];
let row: StoredConnection = { id: "c1", sessionKey: "sess", status: "CONNECTED", qrCode: null, phoneNumber: "910000000000", lastError: null };
let live = "CONNECTED";
let sendFails = false;
const failCalls = new Set<number>();
let calls = 0;
let sequence = 0;
const deps: BaileysDeps = {
  primaryConnection: async () => row,
  updateConnection: async () => undefined,
  initialize: async () => { throw new Error("must not initialize"); },
  logout: async () => { throw new Error("must not logout"); },
  liveStatus: async () => live,
  send: async (_key, payload) => { calls += 1; if (failCalls.has(calls)) throw new Error("bridge said no"); if (sendFails) throw new Error("bridge said no"); sent.push(payload); sequence += 1; return { messageId: `MSG${sequence}` }; },
  env: { WHATSAPP_DELIVERY_ENABLED: "true", WHATSAPP_BRIDGE_URL: "http://bridge.invalid", WHATSAPP_BRIDGE_TOKEN: "x" },
};
vi.mock("@/lib/services/whatsapp-providers", () => ({ linkedDeviceProvider: () => new BaileysProvider(deps), cloudProvider: () => null }));

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
const PRISMA = join(process.cwd(), "node_modules/.bin/prisma");
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; } server.close(() => resolve(address.port)); }); server.on("error", reject); });
}


describe("runSequential", () => {
  it("runs in order, waits only after a step that really sent, counts a throw as failed", async () => {
    const order: string[] = []; const sleeps: number[] = [];
    const results = ["sent", "skipped", "sent", "failed", "boom"] as const;
    const tally = await runSequential(["a", "b", "c", "d", "e"], async (item, index) => { order.push(item); if (results[index] === "boom") throw new Error("x"); return results[index]; }, 1500, async (ms) => { sleeps.push(ms); });
    expect(order).toEqual(["a", "b", "c", "d", "e"]);
    expect(tally).toEqual({ sent: 2, failed: 2, skipped: 1 });
    expect(sleeps).toEqual([1500, 1500, 1500]); // before b (after a), before d (after c), before e (after d); none before c (after skipped b)
  });
});

describe("agents module → WhatsApp reports", () => {
  let workdir = ""; let started = false; let prisma: PrismaClient;
  let actions: typeof import("@/app/(app)/agents/[agentId]/whatsapp-actions");
  let c1 = ""; let c2 = ""; let c3 = ""; let agentId = ""; let idOne = ""; let idTwo = ""; let idThree = "";
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-agentscope-pg-"));
    const port = await freePort();
    execFileSync(join(PG_BIN, "initdb"), ["-D", join(workdir, "data"), "--auth=trust", "--no-sync", "-U", "box", "--locale=C"], { stdio: "pipe" });
    execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-l", join(workdir, "log"), "-o", `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`, "-w", "start"], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "agentscope"], { stdio: "pipe" });
    const url = `postgresql://box@127.0.0.1:${port}/agentscope`;
    execFileSync(PRISMA, ["migrate", "deploy"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    (globalThis as { __agentWaDb?: PrismaClient }).__agentWaDb = prisma;
    Object.assign(process.env, { WHATSAPP_PROVIDER: "baileys", WHATSAPP_CLOUD_ENABLED: "false", WHATSAPP_DEFAULT_COUNTRY_CODE: "91", WHATSAPP_BULK_GAP_MS: "0" });
    userId = (await prisma.user.create({ data: { username: "e2e-scope", normalizedUsername: "e2e-scope", passwordHash: "x", displayName: "E2E" } })).id;
    const company = (name: string) => prisma.company.create({ data: { name, normalizedName: name.toLowerCase(), slug: name.toLowerCase() } }).then((row) => row.id);
    c1 = await company("E2E-Co"); c2 = await company("E2E-Co2"); c3 = await company("E2E-Co3");
    agentId = (await prisma.agent.create({ data: { name: "Prasanna H", normalizedName: "prasanna h" } })).id;
    for (const [companyId, balance] of [[c1, "1400"], [c2, "150"], [c3, "0"]] as const) await prisma.companyAgent.create({ data: { companyId, agentId, currentBalance: balance } });
    const identifier = (companyId: string, value: string, holder: string | null, closedFor?: string) => prisma.agentIdentifier.create({ data: { companyId, agentId: holder, value, normalizedValue: value.toLowerCase(), type: "AGENT", percentageRate: "50", ...(closedFor ? { agentAssignments: { create: { agentId: closedFor, effectiveFrom: new Date("2026-01-01T00:00:00Z"), effectiveTo: new Date("2026-06-01T00:00:00Z") } } } : {}) } }).then((row) => row.id);
    idOne = await identifier(c1, "ID-ONE", agentId); idTwo = await identifier(c1, "ID-TWO", agentId); idThree = await identifier(c2, "ID-THREE", agentId);
    const idOld = await identifier(c1, "ID-OLD", null, agentId);
    let seq = 0;
    const post = async (companyId: string, date: string, kind: "direct" | { identifierId: string; commission?: boolean }, side: "credit" | "debit", amount: number, opening: number, closing: number) => {
      seq += 1;
      let sourceId: string | null = null;
      if (kind !== "direct") sourceId = (await prisma.settlement.create({ data: { companyId, agentId, identifierId: kind.identifierId, settlementDate: new Date(`${date}T00:00:00Z`), amount: String(amount), absoluteAmount: String(amount), agentPercentage: "50", agentShare: String(amount / 2), companyShare: String(amount / 2), idempotencyKey: `scope-${seq}` } })).id;
      await prisma.ledgerEntry.create({ data: { companyId, entryType: kind === "direct" ? "TRANSACTION" : "SETTLEMENT", entryDate: new Date(`${date}T00:00:00Z`), remarks: `E2E-${seq}`, ...(sourceId ? { sourceEntity: "Settlement", sourceId } : {}), lines: { create: [{ companyId, accountType: "AGENT", agentId, coins: String(amount), rate: "1", cashValue: String(amount), credit: side === "credit" ? String(amount) : "0", debit: side === "debit" ? String(amount) : "0", openingBalance: String(opening), closingBalance: String(closing), sequence: 1 }] } } });
    };
    // E2E-Co: a direct entry, two ID-ONE settlements (one debit), one entry of an ID the agent no longer holds. Balance 1400.
    await post(c1, "2026-11-01", "direct", "credit", 1000, 0, 1000);
    await post(c1, "2026-11-02", { identifierId: idOne }, "debit", 300, 1000, 700);
    await post(c1, "2026-11-03", { identifierId: idOne }, "credit", 500, 700, 1200);
    await post(c1, "2026-11-04", { identifierId: idOld }, "credit", 200, 1200, 1400);
    // E2E-Co2: a direct entry and an ID-THREE settlement. Balance 150. E2E-Co3 has no entries at all (ID-TWO neither).
    await post(c2, "2026-11-05", "direct", "credit", 100, 0, 100);
    await post(c2, "2026-11-06", { identifierId: idThree }, "credit", 50, 100, 150);
    actions = await import("@/app/(app)/agents/[agentId]/whatsapp-actions");
  }, 120_000);

  afterAll(async () => {
    process.env = savedEnv;
    await prisma?.$disconnect().catch(() => undefined);
    if (started) { try { execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "fast", "stop"], { stdio: "pipe" }); } catch { /* stopped */ } }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  }, 30_000);

  beforeEach(async () => { perms.clear(); ["agents.read", "ledger.read", "reports.whatsapp", "agents.update"].forEach((key) => perms.add(key)); access.clear(); [c1, c2, c3].forEach((id) => access.add(id)); row = { ...row, status: "CONNECTED" }; live = "CONNECTED"; sendFails = false; failCalls.clear(); calls = 0; sent.length = 0; process.env.WHATSAPP_BULK_GAP_MS = "0"; await prisma.agent.update({ where: { id: agentId }, data: { phone: "+919876543210" } }); });
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries({ agentId, key: crypto.randomUUID(), recipient: "+91 98765 43210", ...values })) data.set(key, value); return data; };
  const png = (index: number) => Buffer.from(sent[index].imageBase64!, "base64");
  const sample = async (name: string, index: number) => { if (process.env.SAMPLE_DIR) { const { writeFileSync } = await import("node:fs"); writeFileSync(join(process.env.SAMPLE_DIR, `${name}.png`), png(index)); writeFileSync(join(process.env.SAMPLE_DIR, `${name}.txt`), sent[index].text ?? ""); } };

  it("company row: every entry of the agent in that company (all IDs + direct), caption lists every assigned ID, colored PNG, recorded", async () => {
    const result = await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "company", companyId: c1 }));
    expect(result).toEqual({ status: "success", message: "Sent to +••••••••3210" });
    expect(sent).toHaveLength(1);
    expect(sent[0].recipient).toBe("919876543210");
    expect(sent[0].text).toBe("*Prasanna H*\n\n*IDs: ID-ONE, ID-TWO*\n\n*you have to pay 1,400*");
    expect(sent[0].text).not.toMatch(/E2E-Co|20\d\d/);
    expect(png(0).subarray(1, 4).toString()).toBe("PNG");
    await sample("agents-module-sample", 0);
    const message = await prisma.waMessage.findFirstOrThrow({ where: { wamid: `MSG${sequence}` }, include: { outbox: true } });
    expect([message.status, message.provider, message.outbox?.status]).toEqual(["SENT", "BAILEYS", "DONE"]);
  });

  it("company row data: all 4 entries (not another company's), balance from the agent's company balance, ID names red only when unassigned", async () => {
    const { loadScope } = await import("./agent-scope-report");
    const data = (await loadScope(agentId, { kind: "company", companyId: c1, label: "E2E-Co" }))!;
    expect(data.count).toBe(4);
    expect(data.balance).toBe(1400);
    expect(data.names.map((name) => name && [name.text, name.red])).toEqual([null, ["Prasanna H (ID-ONE)", false], ["Prasanna H (ID-ONE)", false], ["Prasanna H [ID-OLD]", true]]);
    expect((await loadScope(agentId, { kind: "company", companyId: c2, label: "E2E-Co2" }))!.count).toBe(2);
    expect((await loadScope(agentId, { kind: "company", companyId: c3, label: "E2E-Co3" }))!.count).toBe(0);
  });

  it("ID row: only that ID's entries, balance recomputed from them, caption has the single ID", async () => {
    const result = await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "id", identifierId: idOne }));
    expect(result.status).toBe("success");
    expect(sent).toHaveLength(1);
    // ID-ONE: debit 300 then credit 500 → +200, not the company's 1,400.
    expect(sent[0].text).toBe("*Prasanna H*\n\n*ID: ID-ONE*\n\n*you have to pay 200*");
    const { loadScope } = await import("./agent-scope-report");
    const data = (await loadScope(agentId, { kind: "id", companyId: c1, identifierId: idOne, label: "ID-ONE" }))!;
    expect([data.count, data.balance, data.closings]).toEqual([2, 200, [-300, 200]]);
    expect(data.names.every((name) => name && !name.red && name.text === "Prasanna H (ID-ONE)")).toBe(true);
    await sample("ids-tab-sample", 0);
  });

  it("per-ID balances for the table: one grouped query, equal to each ID report's balance; unassigned ID included, no-entry ID absent", async () => {
    const { agentIdentifierBalances, loadScope } = await import("./agent-scope-report");
    const spy = vi.spyOn(prisma, "$queryRaw");
    const balances = await agentIdentifierBalances(agentId, [c1, c2]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    const idOld = (await prisma.agentIdentifier.findFirstOrThrow({ where: { value: "ID-OLD" } })).id;
    expect(Object.fromEntries(balances)).toEqual({ [idOne]: 200, [idThree]: 50, [idOld]: 200 });
    expect(balances.has(idTwo)).toBe(false);
    for (const [identifierId, companyId, label] of [[idOne, c1, "ID-ONE"], [idThree, c2, "ID-THREE"], [idOld, c1, "ID-OLD"]] as const) {
      expect((await loadScope(agentId, { kind: "id", companyId, identifierId, label }))!.balance).toBe(balances.get(identifierId));
    }
    expect((await agentIdentifierBalances(agentId, [])).size).toBe(0);
  });

  it("ID report also works for an ID the agent no longer holds (red [ID] line in the table); an unrelated ID is refused", async () => {
    const idOld = (await prisma.agentIdentifier.findFirstOrThrow({ where: { value: "ID-OLD" } })).id;
    expect((await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "id", identifierId: idOld }))).status).toBe("success");
    expect(sent[0].text).toBe("*Prasanna H*\n\n*ID: ID-OLD*\n\n*you have to pay 200*");
    const stranger = (await prisma.agentIdentifier.create({ data: { companyId: c1, value: "ID-STRANGER", normalizedValue: "id-stranger", type: "AGENT", percentageRate: "50" } })).id;
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "id", identifierId: stranger }))).toEqual({ status: "error", message: "ID not found for this agent." });
    expect(sent).toHaveLength(1);
  });

  it("ID row with no entries sends nothing", async () => {
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "id", identifierId: idTwo }))).toEqual({ status: "error", message: "No entries to send." });
    expect(sent).toHaveLength(0);
  });

  it("Companies header: one report per company, in order, empty company skipped, preview says how many, needs the confirm", async () => {
    const status = await actions.agentScopeStatusAction(form({ kind: "companies" }));
    expect([status.ready, status.count, status.skipped, status.labels]).toEqual([true, 2, 1, ["E2E-Co", "E2E-Co2"]]);
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "companies" }))).toEqual({ status: "error", message: "Confirm to send these reports." });
    expect(sent).toHaveLength(0);
    const before = await prisma.waMessage.count();
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "companies", confirm: "1" }))).toEqual({ status: "success", message: "2 sent, 1 skipped" });
    expect(sent.map((payload) => payload.text)).toEqual(["*Prasanna H*\n\n*IDs: ID-ONE, ID-TWO*\n\n*you have to pay 1,400*", "*Prasanna H*\n\n*IDs: ID-THREE*\n\n*you have to pay 150*"]);
    expect(await prisma.waMessage.count()).toBe(before + 2);
  });

  it("IDs header: one report per ID the agent holds, ordered by ID, ID without entries skipped", async () => {
    const status = await actions.agentScopeStatusAction(form({ kind: "ids" }));
    expect([status.count, status.skipped, status.labels]).toEqual([2, 1, ["ID-ONE", "ID-THREE"]]);
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "ids", confirm: "1" }))).toEqual({ status: "success", message: "2 sent, 1 skipped" });
    expect(sent.map((payload) => payload.text)).toEqual(["*Prasanna H*\n\n*ID: ID-ONE*\n\n*you have to pay 200*", "*Prasanna H*\n\n*ID: ID-THREE*\n\n*you have to pay 50*"]);
  });

  it("partial failure: the rest still send and the toast says '1 sent, 1 failed'; the failed one is recorded FAILED", async () => {
    failCalls.add(1);
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "companies", confirm: "1" }))).toEqual({ status: "error", message: "1 sent, 1 failed, 1 skipped" });
    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("IDs: ID-THREE");
    expect(await prisma.waMessage.count({ where: { status: "FAILED" } })).toBeGreaterThanOrEqual(1);
  });

  it("sends are spaced by the gap (WHATSAPP_BULK_GAP_MS), none before the first", async () => {
    process.env.WHATSAPP_BULK_GAP_MS = "300";
    const started = Date.now();
    await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "ids", confirm: "1" }));
    expect(Date.now() - started).toBeGreaterThanOrEqual(290);
  });

  it("bulk skips companies the user cannot access; permissions and not-connected are enforced; nothing sent", async () => {
    access.delete(c2);
    expect((await actions.agentScopeStatusAction(form({ kind: "companies" }))).labels).toEqual(["E2E-Co"]);
    expect((await actions.agentScopeStatusAction(form({ kind: "ids" }))).labels).toEqual(["ID-ONE"]);
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "company", companyId: c2 }))).toEqual({ status: "error", message: "forbidden:company" });
    perms.delete("reports.whatsapp");
    await expect(actions.agentScopeStatusAction(form({ kind: "companies" }))).rejects.toThrow("forbidden:reports.whatsapp");
    perms.add("reports.whatsapp");
    live = "INITIALIZING"; row = { ...row, status: "INITIALIZING" };
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "companies", confirm: "1" }))).toEqual({ status: "error", message: "WhatsApp is connecting" });
    expect(sent).toHaveLength(0);
  });

  it("no stored number → clear error even if a recipient is posted, nothing sent or saved; a posted recipient is ignored when a number is stored", async () => {
    await prisma.agent.update({ where: { id: agentId }, data: { phone: null } });
    expect(await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "company", companyId: c1, recipient: "+91 90000 00000", savePhone: "1" }))).toEqual({ status: "error", message: "No WhatsApp number saved" });
    expect(sent).toHaveLength(0);
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).phone).toBeNull();
    await prisma.agent.update({ where: { id: agentId }, data: { phone: "+919876543210" } });
    expect((await actions.sendAgentScopeWhatsAppAction(null, form({ kind: "company", companyId: c1, recipient: "+91 90000 00000" }))).status).toBe("success");
    expect(sent[0].recipient).toBe("919876543210");
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).phone).toBe("+919876543210");
  });
});
