import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { BaileysProvider, type BaileysDeps, type StoredConnection } from "@/lib/whatsapp/baileys/provider";
import { TokenBucket } from "@/lib/whatsapp/rate-limit";
import { agentReportCaption, agentReportShortCaption } from "./agent-report-caption";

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
  requireCompanyCapabilities: async (companyId: string) => { if (!access.has(companyId)) throw new Error("forbidden:company"); },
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

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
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

  beforeEach(async () => { perms.clear(); ["ledger.read", "reports.whatsapp", "agents.update"].forEach((key) => perms.add(key)); access.clear(); access.add(companyId); row = { ...row, status: "CONNECTED" }; live = "CONNECTED"; sendFails = false; sent.length = 0; await prisma.agent.update({ where: { id: agentId }, data: { phone: "+919876543210" } }); });
  const form = (values: Record<string, string>) => { const data = new FormData(); for (const [key, value] of Object.entries({ companyId, agentId, key: crypto.randomUUID(), ...values })) data.set(key, value); return data; };

  it("caption has name, company, period, whole-number totals and closing balance", () => {
    const text = agentReportCaption({ agentName: "A", companyName: "C", balance: "-1234.5", lines: [{ credit: "10.4", debit: "0", entry: { entryDate: new Date("2026-11-02T00:00:00Z") } }, { credit: "0", debit: "1244.9", entry: { entryDate: new Date("2026-11-20T00:00:00Z") } }] });
    expect(text).toBe("*A* · C\nEntries: 2 (2nd NOV 2026 – 20th NOV 2026)\nCredit: 10 · Debit: 1,245\nClosing balance: *-1,235*");
  });

  it("short caption (text + image): bold name, IDs and balance direction only; no company, dates or credit/debit", () => {
    expect(agentReportShortCaption({ agentName: "Prasanna H", ids: ["ID-1", "ID-2"], balance: "-60000" })).toBe("*Prasanna H*\n\n*IDs: ID-1, ID-2*\n\n*You'll receive 60,000*");
    expect(agentReportShortCaption({ agentName: "Prasanna H agent", balance: "60000.4" })).toBe("*Prasanna H agent*\n\n*you have to pay 60,000*");
    // A blank line between every caption line: name, IDs, balance.
    expect(agentReportShortCaption({ agentName: "P", ids: ["I1", "I2"], balance: "60000" }).split("\n")).toEqual(["*P*", "", "*IDs: I1, I2*", "", "*you have to pay 60,000*"]);
    expect(agentReportShortCaption({ agentName: "P", ids: ["I1"], balance: "-5", singleId: true }).split("\n")).toEqual(["*P*", "", "*ID: I1*", "", "*You'll receive 5*"]);
    // Never appends "agent": a name without it stays as stored, one that already has it is untouched.
    expect(agentReportShortCaption({ agentName: "Prasanna H", balance: "0" }).split("\n")[0]).toBe("*Prasanna H*");
    expect(agentReportShortCaption({ agentName: "Prasanna H", ids: ["ID-1"], balance: "-60000" })).not.toMatch(/agent/i);
    expect(agentReportShortCaption({ agentName: "A", balance: "-1234567.5" })).toContain("*You'll receive 12,34,568*");
    expect(agentReportShortCaption({ agentName: "A*", balance: "0" })).toBe("*A*\n\n*Balance 0*");
    expect(agentReportShortCaption({ agentName: "A", ids: ["X"], balance: "-60000" })).not.toMatch(/credit|debit|20\d\d|\b(Jan|Nov)\b/i);
  });

  it("status: ready, shows the stored number", async () => {
    expect(await actions.agentWhatsAppStatusAction(form({}))).toEqual({ ready: true, state: "Connected", phone: "+919876543210", phoneMasked: "+••••••••3210", canSavePhone: true });
    await prisma.agent.update({ where: { id: agentId }, data: { phone: null } });
    expect(await actions.agentWhatsAppStatusAction(form({}))).toMatchObject({ phone: null, phoneMasked: null });
    live = "INITIALIZING"; row = { ...row, status: "INITIALIZING" };
    expect((await actions.agentWhatsAppStatusAction(form({}))).ready).toBe(false);
  });

  it("enforces permissions and company scoping", async () => {
    perms.delete("reports.whatsapp");
    await expect(actions.agentWhatsAppStatusAction(form({}))).rejects.toThrow("forbidden:reports.whatsapp");
    perms.add("reports.whatsapp");
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ companyId: otherCompanyId, mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "forbidden:company" });
    access.add(otherCompanyId);
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ companyId: otherCompanyId, mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "Agent not found in this company." });
    expect(sent).toHaveLength(0);
  });

  it("no stored number → clear error even if a recipient is posted, nothing sent", async () => {
    await prisma.agent.update({ where: { id: agentId }, data: { phone: null } });
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "No WhatsApp number saved" });
    expect(sent).toHaveLength(0);
  });

  it("not connected → error, nothing sent", async () => {
    live = "INITIALIZING"; row = { ...row, status: "INITIALIZING" };
    expect(await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "WhatsApp is connecting" });
    expect(sent).toHaveLength(0);
  });

  it("text only: summary text to the stored number (a posted recipient is ignored), recorded SENT", async () => {
    const result = await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 90000 00000", savePhone: "1" }));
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
    expect(sent[1].text).toBe("*E2E-Agent*\n\n*you have to pay 12,346*");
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
  it("Cloud API error: with the default provider (cloud, not configured) a CONNECTED Web session still sends; not connected says why, never 'Cloud API not configured'", async () => {
    const previous = process.env.WHATSAPP_PROVIDER;
    process.env.WHATSAPP_PROVIDER = "cloud";
    try {
      expect((await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 98765 43210" }))).status).toBe("success");
      expect(sent).toHaveLength(1);
      live = "INITIALIZING"; row = { ...row, status: "INITIALIZING" };
      expect(await actions.sendAgentReportWhatsAppAction(null, form({ mode: "text", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "WhatsApp is connecting" });
      expect(sent).toHaveLength(1);
    } finally { if (previous === undefined) delete process.env.WHATSAPP_PROVIDER; else process.env.WHATSAPP_PROVIDER = previous; }
  });

  it("icon pop-up 'Send to WhatsApp': PNG goes as an image, PDF and CSV as documents, WhatsApp copies (card look, page 1), bold caption, recorded in history", async () => {
    const { buildLedgerExportFile } = await import("./ledger-export-file");
    const caption = "*E2E-Agent*\n\n*you have to pay 12,346*";
    const { longDateKolkata } = await import("./agent-report-send");
    const today = longDateKolkata();
    for (const format of ["png", "pdf", "csv"]) expect((await actions.sendAgentExportWhatsAppAction(null, form({ format, recipient: "+91 98765 43210" }))).status).toBe("success");
    expect(sent).toHaveLength(3);
    const [png, pdf, csv] = sent;
    const cardPng = Buffer.from(png.imageBase64!, "base64");
    expect(cardPng.subarray(1, 4).toString()).toBe("PNG");
    expect(cardPng.equals(Buffer.from((await buildLedgerExportFile(companyId, agentId, "png"))!.bytes))).toBe(false); // the download PNG is a different (existing) layout
    expect([png.text, png.imageFilename, png.documentBase64]).toEqual([caption, `E2E-Agent ${today}.png`, undefined]);
    expect(Buffer.from(pdf.documentBase64!, "base64").subarray(0, 4).toString()).toBe("%PDF");
    expect([pdf.text, pdf.documentFilename, pdf.documentMimetype, pdf.imageBase64]).toEqual([caption, `E2E-Agent ${today}.pdf`, "application/pdf", undefined]);
    const csvText = Buffer.from(csv.documentBase64!, "base64").toString();
    expect(csvText.startsWith('\uFEFF"Date","Account","Type"')).toBe(true);
    expect(csvText.split("\r\n")).toHaveLength(3); // header + 2 entries (fewer than a page)
    expect([csv.text, csv.documentFilename, csv.documentMimetype]).toEqual([caption, `E2E-Agent ${today}.csv`, "text/csv"]);
    const kinds = (await prisma.waMessage.findMany({ where: { wamid: { in: ["MSG1", "MSG2", "MSG3"].map((_, index) => `MSG${sequence - 2 + index}`) } }, orderBy: { createdAt: "asc" } })).map((message) => message.kind);
    expect(kinds).toEqual(["IMAGE", "DOCUMENT", "DOCUMENT"]);
    expect(await prisma.auditLog.count({ where: { action: "whatsapp.agent_report.sent", entityType: "WaMessage", entityId: { in: (await prisma.waMessage.findMany({ where: { kind: "DOCUMENT" }, select: { id: true } })).map((message) => message.id) } } })).toBeGreaterThanOrEqual(2);
  });

  it("icon pop-up send: needs permissions, a number, and a connected session", async () => {
    perms.delete("reports.whatsapp");
    await expect(actions.sendAgentExportWhatsAppAction(null, form({ format: "pdf", recipient: "+91 98765 43210" }))).resolves.toMatchObject({ status: "error" });
    perms.add("reports.whatsapp");
    live = "DISCONNECTED"; row = { ...row, status: "DISCONNECTED" };
    expect(await actions.sendAgentExportWhatsAppAction(null, form({ format: "csv", recipient: "+91 98765 43210" }))).toEqual({ status: "error", message: "WhatsApp not connected" });
    expect(sent).toHaveLength(0);
  });
  it("WhatsApp sends (PNG, PDF and CSV) carry page 1 only (newest 20, newest first); the downloads keep every row, in the coloured card look; non-zero rates survive in PDF/PNG/CSV", async () => {
    const big = await prisma.agent.create({ data: { name: "E2E-Big", normalizedName: "e2e-big", phone: "+919876543210" } });
    await prisma.companyAgent.create({ data: { companyId, agentId: big.id, currentBalance: "-5000" } });
    const total = 70;
    for (let index = 0; index < total; index += 1) {
      await prisma.ledgerEntry.create({ data: { companyId, entryType: "TRANSACTION", entryDate: new Date(Date.UTC(2026, 8, 1 + index)), remarks: `E2E-B${String(index).padStart(2, "0")}`, lines: { create: [{ companyId, accountType: "AGENT", agentId: big.id, coins: "1000", rate: index === 0 ? "0.4" : "0.95", cashValue: index === 0 ? "400" : "950", credit: index === 0 ? "400" : "950", debit: "0", openingBalance: "0", closingBalance: String(950 * (index + 1)), sequence: 1 }] } } });
    }
    const { buildLedgerExportFile, ledgerCsvBytes } = await import("./ledger-export-file");
    const { ledgerExportLines, ledgerExportTable } = await import("./ledger-export");
    const { sendRowIndexes, WHATSAPP_SEND_FIRST_PAGE_ONLY } = await import("./agent-report-send");
    expect(WHATSAPP_SEND_FIRST_PAGE_ONLY).toBe(true);
    const data = (format: string) => form({ agentId: big.id, format, recipient: "+91 98765 43210" });

    // WhatsApp CSV: header + the 20 newest rows, newest first.
    expect((await actions.sendAgentExportWhatsAppAction(null, data("csv"))).status).toBe("success");
    const csvRows = Buffer.from(sent[0].documentBase64!, "base64").toString().split("\r\n");
    expect(csvRows).toHaveLength(21);
    expect(csvRows[1]).toContain("E2E-B69");
    expect(csvRows[20]).toContain("E2E-B50");
    expect(csvRows.join("\n")).not.toContain("E2E-B49");
    // WhatsApp PDF / PNG: one image-only page (a card), still valid files.
    expect((await actions.sendAgentExportWhatsAppAction(null, data("pdf"))).status).toBe("success");
    expect((await actions.sendAgentExportWhatsAppAction(null, data("png"))).status).toBe("success");
    const pdfBytes = Buffer.from(sent[1].documentBase64!, "base64");
    expect(pdfBytes.subarray(0, 4).toString()).toBe("%PDF");
    expect((pdfBytes.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length).toBe(1);
    expect(Buffer.from(sent[2].imageBase64!, "base64").subarray(1, 4).toString()).toBe("PNG");
    expect(sendRowIndexes(70, false)).toHaveLength(70); // the one switch: false = every row
    expect(sendRowIndexes(70, true)).toHaveLength(20);

    // Downloads: every row, existing layout (company name + entry count stay), unchanged by the WhatsApp rules.
    const loaded = (await ledgerExportLines(companyId, big.id))!;
    const { table } = await ledgerExportTable(companyId, big.id, loaded);
    expect(table.rows).toHaveLength(total);
    expect(table.title).toBe("E2E-Big ledger entries");
    expect(table.subtitle).toContain("E2E-Co");
    expect(table.subtitle).toContain("70 entries");
    // Rate: the PDF/PNG table used to format it with 0 decimals ("0.95" -> "1", "0.4" -> "0"); now two decimals like the card.
    expect(table.columns[4]).toBe("Rate");
    expect(table.rows[0][4]).toBe("0.40");
    expect(table.rows[1][4]).toBe("0.95");
    const downloadCsv = Buffer.from((await buildLedgerExportFile(companyId, big.id, "csv"))!.bytes).toString().split("\r\n");
    expect(downloadCsv).toHaveLength(total + 1);
    expect(downloadCsv[1].split(",")[5]).toBe('"0.4"');
    expect(downloadCsv[2].split(",")[5]).toBe('"0.95"');
    expect(Buffer.from(ledgerCsvBytes(loaded.lines)).toString().split("\r\n")).toHaveLength(total + 1);
    // Download PDF / PNG: coloured entries card, company name + entry count, every row (multi-page PDF, tall PNG).
    const downloadPdf = (await buildLedgerExportFile(companyId, big.id, "pdf"))!;
    const downloadPdfBytes = Buffer.from(downloadPdf.bytes);
    expect(downloadPdfBytes.subarray(0, 4).toString()).toBe("%PDF");
    expect((downloadPdfBytes.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(downloadPdf.filename).toBe("e2e-co-e2e-big-ledger.pdf");
    const downloadPng = (await buildLedgerExportFile(companyId, big.id, "png"))!;
    const pngMeta = await (await import("sharp")).default(Buffer.from(downloadPng.bytes)).metadata();
    expect([pngMeta.format, pngMeta.width]).toEqual(["png", 1500]);
    expect(pngMeta.height!).toBeGreaterThan(2000); // all 70 rows in one tall image
    expect(downloadPng.filename).toBe("e2e-co-e2e-big-ledger.png");
    const sendPngMeta = await (await import("sharp")).default(Buffer.from(sent[2].imageBase64!, "base64")).metadata();
    expect(sendPngMeta.height!).toBeLessThan(900); // WhatsApp copy: 20 rows only

    if (process.env.SAMPLE_DIR) {
      const { writeFileSync } = await import("node:fs");
      writeFileSync(join(process.env.SAMPLE_DIR, "whatsapp-send-sample.pdf"), pdfBytes);
      writeFileSync(join(process.env.SAMPLE_DIR, "download-sample.pdf"), downloadPdf.bytes);
      writeFileSync(join(process.env.SAMPLE_DIR, "download-sample.png"), downloadPng.bytes);
      writeFileSync(join(process.env.SAMPLE_DIR, "whatsapp-send-sample.csv"), Buffer.from(sent[0].documentBase64!, "base64"));
      writeFileSync(join(process.env.SAMPLE_DIR, "whatsapp-csv-rowcount.txt"), `whatsapp csv data rows: ${csvRows.length - 1}\ndownload csv data rows: ${downloadCsv.length - 1}\n`);
      writeFileSync(join(process.env.SAMPLE_DIR, "whatsapp-send-sample.png"), Buffer.from(sent[2].imageBase64!, "base64"));
    }
  });
});
