import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BaileysProvider, type BaileysDeps, type StoredConnection } from "@/lib/whatsapp/baileys/provider";
import { TokenBucket } from "@/lib/whatsapp/rate-limit";
import { agentReportCaption } from "./agent-report-caption";

/**
 * Agent page → WhatsApp, on a throw-away Postgres. The bridge is a mock: nothing reaches WhatsApp.
 * Covers access control, phone handling, the three modes (text / PNG / PNG + caption) and the recorded rows.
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
}));
vi.mock("@/lib/auth/session", () => ({ requireSession: async () => ({ userId, user: { roles: [] } }) }));

const sent: Parameters<BaileysDeps["send"]>[1][] = [];
let row: StoredConnection = { id: "c1", sessionKey: "sess", status: "CONNECTED", qrCode: null, phoneNumber: "910000000000", lastError: null };
let live = "CONNECTED";
let sendFails = false;
let sequence = 0;
const deps: BaileysDeps = {
  primaryConnection: async () => row,
  updateConnection: async () => undefined,
  initialize: async () => { throw new Error("must not initialize"); },
  logout: async () => { throw new Error("must not logout"); },
  liveStatus: async () => live,
  send: async (_key, payload) => { if (sendFails) throw new Error("bridge said no"); sent.push(payload); sequence += 1; return { messageId: `MSG${sequence}` }; },
  env: { WHATSAPP_DELIVERY_ENABLED: "true", WHATSAPP_BRIDGE_URL: "http://bridge.invalid", WHATSAPP_BRIDGE_TOKEN: "x" },
};
vi.mock("@/lib/services/whatsapp-providers", () => ({ linkedDeviceProvider: () => new BaileysProvider(deps), cloudProvider: () => null }));

const PG_BIN = "/usr/lib/postgresql/17/bin";
const PRISMA = join(process.cwd(), "node_modules/.bin/prisma");
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => { const server = createServer(); server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; } server.close(() => resolve(address.port)); }); server.on("error", reject); });
}

describe("agent entries → WhatsApp", () => {
  let workdir = ""; let started = false; let prisma: PrismaClient;
  let actions: typeof import("@/app/(app)/companies/[companyId]/whatsapp-actions");
  let outbox: typeof import("./whatsapp-outbox");
  let companyId = ""; let agentId = ""; let otherCompanyId = "";
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-agentwa-pg-"));
    const port = await freePort();
    execFileSync(join(PG_BIN, "initdb"), ["-D", join(workdir, "data"), "--auth=trust", "--no-sync", "-U", "box", "--locale=C"], { stdio: "pipe" });
    execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-l", join(workdir, "log"), "-o", `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`, "-w", "start"], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "agentwa"], { stdio: "pipe" });
    const url = `postgresql://box@127.0.0.1:${port}/agentwa`;
    execFileSync(PRISMA, ["migrate", "deploy"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    (globalThis as { __agentWaDb?: PrismaClient }).__agentWaDb = prisma;
    Object.assign(process.env, { WHATSAPP_PROVIDER: "baileys", WHATSAPP_CLOUD_ENABLED: "false", WHATSAPP_DEFAULT_COUNTRY_CODE: "91" });
    userId = (await prisma.user.create({ data: { username: "e2e-wa", normalizedUsername: "e2e-wa", passwordHash: "x", displayName: "E2E" } })).id;
    const company = await prisma.company.create({ data: { name: "E2E-Co", normalizedName: "e2e-co", slug: "e2e-co" } });
    const other = await prisma.company.create({ data: { name: "E2E-Other", normalizedName: "e2e-other", slug: "e2e-other" } });
    const agent = await prisma.agent.create({ data: { name: "E2E-Agent", normalizedName: "e2e-agent" } });
    companyId = company.id; otherCompanyId = other.id; agentId = agent.id;
    await prisma.companyAgent.create({ data: { companyId, agentId, currentBalance: "12345.6" } });
    const lines = [{ date: "2026-11-02", credit: "10000.4", debit: "0", closing: "10000.4" }, { date: "2026-11-20", credit: "2345.2", debit: "0", closing: "12345.6" }];
    for (const [index, line] of lines.entries()) {
      await prisma.ledgerEntry.create({ data: { companyId, entryType: "TRANSACTION", entryDate: new Date(`${line.date}T00:00:00Z`), remarks: `E2E-${index}`, lines: { create: [{ companyId, accountType: "AGENT", agentId, coins: line.credit, rate: "1", cashValue: line.credit, credit: line.credit, debit: line.debit, openingBalance: "0", closingBalance: line.closing, sequence: 1 }] } } });
    }
    actions = await import("@/app/(app)/companies/[companyId]/whatsapp-actions");
    outbox = await import("./whatsapp-outbox");
  }, 120_000);

  afterAll(async () => {
    process.env = savedEnv;
    await prisma?.$disconnect().catch(() => undefined);
    if (started) { try { execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "fast", "stop"], { stdio: "pipe" }); } catch { /* stopped */ } }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  }, 30_000);

  beforeEach(() => { perms.clear(); ["ledger.read", "whatsapp.send", "agents.update"].forEach((key) => perms.add(key)); access.clear(); access.add(companyId); row = { ...row, status: "CONNECTED" }; live = "CONNECTED"; sendFails = false; sent.length = 0; });
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries({ companyId, agentId, key: crypto.randomUUID(), ...values })) data.set(key, value); return data; };

  it("caption has name, company, period, whole-number totals and closing balance", () => {
    const text = agentReportCaption({ agentName: "A", companyName: "C", balance: "-1234.5", lines: [{ credit: "10.4", debit: "0", entry: { entryDate: new Date("2026-11-02T00:00:00Z") } }, { credit: "0", debit: "1244.9", entry: { entryDate: new Date("2026-11-20T00:00:00Z") } }] });
    expect(text).toBe("*A* · C\nEntries: 2 (2nd NOV 2026 – 20th NOV 2026)\nCredit: 10 · Debit: 1,245\nClosing balance: *-1,235*");
  });

  it("status: ready, no phone yet, may save", async () => {
    expect(await actions.agentWhatsAppStatusAction(form({}))).toEqual({ ready: true, state: "Connected", phone: null, phoneMasked: null, canSavePhone: true });
    live = "INITIALIZING"; row = { ...row, status: "INITIALIZING" };
    expect((await actions.agentWhatsAppStatusAction(form({}))).ready).toBe(false);
  });

  it("enforces permissions and company scoping", async () => {
    perms.delete("whatsapp.send");
    await expect(actions.agentWhatsAppStatusAction(form({}))).rejects.toThrow("forbidden:whatsapp.send");
    perms.add("whatsapp.send");
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ companyId: otherCompanyId, mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "forbidden:company" });
    access.add(otherCompanyId);
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ companyId: otherCompanyId, mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "Agent not found in this company." });
    expect(sent).toHaveLength(0);
  });

  it("no phone and none typed → clear error, nothing sent", async () => {
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text" }))).toEqual({ status: "error", message: "No WhatsApp number for this agent." });
    expect(sent).toHaveLength(0);
  });

  it("not connected → error, nothing sent", async () => {
    live = "INITIALIZING"; row = { ...row, status: "INITIALIZING" };
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "WhatsApp is connecting" });
    expect(sent).toHaveLength(0);
  });

  it("text only: summary text to the typed number, saved to the agent, recorded SENT", async () => {
    const result = await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 98765 43210", savePhone: "1" }));
    expect(result.status).toBe("success");
    expect(sent).toEqual([{ recipient: "919876543210", text: "*E2E-Agent* · E2E-Co\nEntries: 2 (2nd NOV 2026 – 20th NOV 2026)\nCredit: 12,346 · Debit: 0\nClosing balance: *12,346*" }]);
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: agentId } })).phone).toBe("+919876543210");
    const message = await prisma.waMessage.findFirstOrThrow({ where: { wamid: `MSG${sequence}` }, include: { outbox: true } });
    expect([message.status, message.kind, message.provider, message.outbox?.status]).toEqual(["SENT", "TEXT", "BAILEYS", "DONE"]);
  });

  it("image only: the PNG export bytes, no caption; text + image: PNG with the summary as caption; bytes not stored", async () => {
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ mode: "image" }))).toEqual({ status: "success", message: "Sent to +••••••••3210" });
    expect((await actions.sendAgentReportWhatsAppAction(null, form({ mode: "both" }))).status).toBe("success");
    expect(sent).toHaveLength(2);
    const png = Buffer.from(sent[0].imageBase64!, "base64");
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(sent[0].text).toBeUndefined();
    expect(sent[0].imageFilename).toBe("e2e-co-e2e-agent-ledger.png");
    expect(sent[1].text).toContain("Closing balance: *12,346*");
    expect(sent[1].recipient).toBe("919876543210");
    const stored = await prisma.waMessage.findFirstOrThrow({ where: { wamid: `MSG${sequence}` } });
    expect(JSON.stringify(stored.payload)).not.toContain(sent[1].imageBase64!.slice(0, 40));
  });

  it("same pop-up key is sent once; failure is recorded FAILED/DEAD and never picked up by the worker", async () => {
    const data = form({ mode: "text" });
    await actions.sendAgentReportWhatsAppAction(null, data);
    await actions.sendAgentReportWhatsAppAction(null, data);
    expect(sent).toHaveLength(1);
    sendFails = true;
    const failed = await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text" }));
    expect(failed).toEqual({ status: "error", message: "Failed: bridge said no" });
    const message = await prisma.waMessage.findFirstOrThrow({ where: { status: "FAILED" }, include: { outbox: true } });
    expect(message.outbox?.status).toBe("DEAD");
    sendFails = false;
    const counts = await outbox.drainOutbox(prisma, { workerId: "t", providers: { BAILEYS: new BaileysProvider(deps) }, bucket: new TokenBucket(50) });
    expect(counts.sent + counts.dead + counts.retried).toBe(0);
    expect(sent).toHaveLength(1);
  });
});
