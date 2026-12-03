import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { CloudApiClient } from "@/lib/whatsapp/cloud/client";
import { CloudProvider } from "@/lib/whatsapp/cloud/provider";
import { cloudConfig } from "@/lib/whatsapp/config";
import { TokenBucket } from "@/lib/whatsapp/rate-limit";
import { signBody } from "@/lib/whatsapp/webhook/signature";
import { processWebhookEvents } from "./whatsapp-inbox";
import { drainOutbox, enqueueMessage } from "./whatsapp-outbox";

/**
 * Integration test on a throw-away Postgres (all migrations applied): webhook route → DB → worker processing,
 * and outbox → mocked Graph API. No network call to Meta is made: fetch is a local mock.
 */
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ get db() { return (globalThis as { __waTestDb?: PrismaClient }).__waTestDb; } }));

const PG_BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/17/bin";
const PRISMA = join(process.cwd(), "node_modules/.bin/prisma");
const SECRET = "integration-app-secret";
const VERIFY = "integration-verify-token-123";
const PNID = "109876543210987";
const ENV = { WHATSAPP_PHONE_NUMBER_ID: PNID, WHATSAPP_ACCESS_TOKEN: "TEST_TOKEN", WHATSAPP_APP_SECRET: SECRET, WHATSAPP_WEBHOOK_VERIFY_TOKEN: VERIFY, WHATSAPP_CLOUD_ENABLED: "true", WHATSAPP_GRAPH_BASE_URL: "https://graph.mock.invalid" };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.listen(0, "127.0.0.1", () => { const address = server.address(); if (!address || typeof address === "string") { server.close(); reject(new Error("no port")); return; } server.close(() => resolve(address.port)); });
    server.on("error", reject);
  });
}

const inbound = (wamid: string, from: string, seconds: number, text = "hi") => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "910000000000", phone_number_id: PNID }, contacts: [{ wa_id: from, profile: { name: "Own" } }], messages: [{ from, id: wamid, timestamp: String(seconds), type: "text", text: { body: text } }] } }] }] });
const statuses = (...items: { id: string; status: string; t: number; code?: number }[]) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: PNID }, statuses: items.map((item) => ({ id: item.id, status: item.status, timestamp: String(item.t), recipient_id: "919876543210", ...(item.code ? { errors: [{ code: item.code, title: "Undeliverable" }] } : {}) })) } }] }] });

describe("WhatsApp module against Postgres", () => {
  let workdir = "";
  let started = false;
  let prisma: PrismaClient;
  let route: typeof import("@/app/api/whatsapp/webhook/route");
  const savedEnv = { ...process.env };

  beforeAll(async () => {
    workdir = mkdtempSync(join(tmpdir(), "maibook-wa-pg-"));
    const port = await freePort();
    execFileSync(join(PG_BIN, "initdb"), ["-D", join(workdir, "data"), "--auth=trust", "--no-sync", "-U", "box", "--locale=C"], { stdio: "pipe" });
    execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-l", join(workdir, "log"), "-o", `-p ${port} -k ${workdir} -c listen_addresses=127.0.0.1`, "-w", "start"], { stdio: "pipe" });
    started = true;
    execFileSync(join(PG_BIN, "createdb"), ["-h", "127.0.0.1", "-p", String(port), "-U", "box", "maibook_wa_test"], { stdio: "pipe" });
    const url = `postgresql://box@127.0.0.1:${port}/maibook_wa_test`;
    execFileSync(PRISMA, ["migrate", "deploy"], { cwd: process.cwd(), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    await prisma.$connect();
    (globalThis as { __waTestDb?: PrismaClient }).__waTestDb = prisma;
    Object.assign(process.env, ENV);
    route = await import("@/app/api/whatsapp/webhook/route");
  }, 90_000);

  afterAll(async () => {
    process.env = savedEnv;
    await prisma?.$disconnect().catch(() => undefined);
    if (started) { try { execFileSync(join(PG_BIN, "pg_ctl"), ["-D", join(workdir, "data"), "-m", "fast", "stop"], { stdio: "pipe" }); } catch { /* stopped */ } }
    if (workdir) rmSync(workdir, { recursive: true, force: true });
  }, 30_000);

  const post = (body: unknown, signature?: string) => {
    const raw = JSON.stringify(body);
    return route.POST(new Request("https://maibook.test/api/whatsapp/webhook", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-hub-signature-256": signature ?? signBody(raw, SECRET) } }));
  };

  function graphMock(responses: (() => Response)[]) {
    const calls: { url: string; body: unknown }[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : init?.body });
      const next = responses.shift();
      if (!next) throw new Error("unexpected Graph call");
      return next();
    });
    const config = cloudConfig(ENV);
    return { calls, provider: new CloudProvider(config, new CloudApiClient(config, fetchMock), ENV) };
  }
  const ok = (id: string) => () => Response.json({ messaging_product: "whatsapp", messages: [{ id }] });
  const drain = (provider: CloudProvider, rate = 50, now?: () => Date) => drainOutbox(prisma, { workerId: "test", providers: { CLOUD: provider }, bucket: new TokenBucket(rate), now, random: () => 0 });

  it("GET handshake echoes the challenge only with the verify token", async () => {
    const good = await route.GET(new Request(`https://maibook.test/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=777`));
    expect(good.status).toBe(200);
    expect(await good.text()).toBe("777");
    expect((await route.GET(new Request("https://maibook.test/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=bad&hub.challenge=1"))).status).toBe(403);
  });

  it("POST verifies the signature, stores once, and the worker creates contact + message idempotently", async () => {
    const now = Math.floor(Date.now() / 1000);
    expect((await post(inbound("wamid.IN-1", "919876543210", now), "sha256=" + "0".repeat(64))).status).toBe(401);
    expect(await prisma.waWebhookEvent.count()).toBe(0);
    expect((await post(inbound("wamid.IN-1", "919876543210", now))).status).toBe(200);
    expect((await post(inbound("wamid.IN-1", "919876543210", now))).status).toBe(200); // Meta retry, same body
    expect(await prisma.waWebhookEvent.count()).toBe(1);
    // Same message id in a different body (e.g. batched differently) must not duplicate the message.
    expect((await post({ ...inbound("wamid.IN-1", "919876543210", now), extra: 1 })).status).toBe(200);
    expect(await processWebhookEvents(prisma, { phoneNumberId: PNID })).toBe(2);
    expect(await prisma.waMessage.count({ where: { wamid: "wamid.IN-1" } })).toBe(1);
    const contact = await prisma.waContact.findUniqueOrThrow({ where: { waId: "919876543210" } });
    expect(contact).toMatchObject({ e164: "+919876543210", profileName: "Own" });
    expect(contact.lastInboundAt?.getTime()).toBe(now * 1000);
    expect(await prisma.waWebhookEvent.count({ where: { status: "PROCESSED" } })).toBe(2);
  });

  it("a garbage body that passes the signature is stored, then rejected by the worker", async () => {
    expect((await post({ object: "page", entry: [] })).status).toBe(200);
    await processWebhookEvents(prisma);
    expect(await prisma.waWebhookEvent.count({ where: { status: "REJECTED" } })).toBe(1);
  });

  it("outbox sends text inside the window via the mocked Graph API, then applies delivered/read in any order", async () => {
    const { calls, provider } = graphMock([ok("wamid.OUT-1")]);
    const { message } = await enqueueMessage(prisma, { to: "9876543210", content: { kind: "text", body: "Your report" }, idempotencyKey: "test-1" });
    expect((await enqueueMessage(prisma, { to: "9876543210", content: { kind: "text", body: "Your report" }, idempotencyKey: "test-1" })).duplicate).toBe(true);
    expect(await drain(provider)).toMatchObject({ sent: 1, dead: 0 });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`https://graph.mock.invalid/v23.0/${PNID}/messages`);
    expect(calls[0].body).toMatchObject({ to: "919876543210", type: "text", text: { body: "Your report" } });
    expect(await prisma.waMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({ status: "SENT", wamid: "wamid.OUT-1" });
    expect(await prisma.waOutbox.findUniqueOrThrow({ where: { messageId: message.id } })).toMatchObject({ status: "DONE", attempts: 1 });
    await post(statuses({ id: "wamid.OUT-1", status: "read", t: 200 }, { id: "wamid.OUT-1", status: "delivered", t: 100 }));
    await post(statuses({ id: "wamid.OUT-1", status: "sent", t: 50 }));
    await processWebhookEvents(prisma);
    const after = await prisma.waMessage.findUniqueOrThrow({ where: { id: message.id } });
    expect(after.status).toBe("READ");
    expect(after.deliveredAt?.getTime()).toBe(100_000);
    expect(after.readAt?.getTime()).toBe(200_000);
    expect(await prisma.waStatusEvent.count({ where: { wamid: "wamid.OUT-1" } })).toBe(3);
  });

  it("a status that arrives before the send result is replayed once the wamid is known", async () => {
    await post(statuses({ id: "wamid.EARLY", status: "delivered", t: 300 }));
    await processWebhookEvents(prisma);
    const { provider } = graphMock([ok("wamid.EARLY")]);
    const { message } = await enqueueMessage(prisma, { to: "+919876543210", content: { kind: "text", body: "early" } });
    await drain(provider);
    expect(await prisma.waMessage.findUniqueOrThrow({ where: { id: message.id } })).toMatchObject({ status: "DELIVERED", wamid: "wamid.EARLY" });
  });

  it("outside the 24h window it sends the fallback template, or dead-letters without one", async () => {
    const { calls, provider } = graphMock([ok("wamid.TPL")]);
    const withFallback = await enqueueMessage(prisma, { to: "+971501234567", content: { kind: "text", body: "free text" }, fallbackTemplate: { name: "maibook_session_open", params: ["Tulasiram"] } });
    const without = await enqueueMessage(prisma, { to: "+971501234567", content: { kind: "text", body: "no template" } });
    const counts = await drain(provider);
    expect(counts).toMatchObject({ sent: 1, dead: 1 });
    expect(calls).toHaveLength(1);
    expect(calls[0].body).toMatchObject({ type: "template", template: { name: "maibook_session_open", components: [{ type: "body", parameters: [{ text: "Tulasiram" }] }] } });
    expect(await prisma.waMessage.findUniqueOrThrow({ where: { id: withFallback.message.id } })).toMatchObject({ status: "SENT", templateName: "maibook_session_open" });
    expect(await prisma.waMessage.findUniqueOrThrow({ where: { id: without.message.id } })).toMatchObject({ status: "FAILED", errorKind: "window" });
    expect(await prisma.waOutbox.findUniqueOrThrow({ where: { messageId: without.message.id } })).toMatchObject({ status: "DEAD" });
  });

  it("429 and 5xx retry with backoff, then dead-letter after max attempts; permanent errors stop at once", async () => {
    // Always in the future: rows are enqueued with run_after = real now, so a fixed past date would leave them "not due".
    const t0 = new Date(Date.now() + 24 * 3600_000);
    const tpl = { kind: "template" as const, name: "maibook_test", language: "en", bodyParams: [] };
    const retry = await enqueueMessage(prisma, { to: "+447700900123", content: tpl, maxAttempts: 2 });
    const limited = graphMock([() => new Response(JSON.stringify({ error: { code: 130429, message: "Rate limit hit" } }), { status: 429, headers: { "retry-after": "60" } })]);
    expect(await drain(limited.provider, 50, () => t0)).toMatchObject({ retried: 1 });
    const pending = await prisma.waOutbox.findUniqueOrThrow({ where: { messageId: retry.message.id } });
    expect(pending).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(pending.runAfter.getTime()).toBe(t0.getTime() + 60_000);
    expect(await prisma.waMessage.findUniqueOrThrow({ where: { id: retry.message.id } })).toMatchObject({ status: "QUEUED", errorKind: "rate_limit", errorCode: 130429 });
    // Not due yet: nothing is sent.
    const idle = graphMock([]);
    expect(await drain(idle.provider, 50, () => new Date(t0.getTime() + 30_000))).toMatchObject({ sent: 0, retried: 0 });
    const down = graphMock([() => new Response(JSON.stringify({ error: { code: 1, message: "Unknown" } }), { status: 500 })]);
    expect(await drain(down.provider, 50, () => new Date(t0.getTime() + 61_000))).toMatchObject({ dead: 1 });
    expect(await prisma.waOutbox.findUniqueOrThrow({ where: { messageId: retry.message.id } })).toMatchObject({ status: "DEAD", attempts: 2 });

    const bad = await enqueueMessage(prisma, { to: "+447700900124", content: tpl });
    const permanent = graphMock([() => new Response(JSON.stringify({ error: { code: 131026, message: "Message undeliverable" } }), { status: 400 })]);
    expect(await drain(permanent.provider)).toMatchObject({ dead: 1 });
    expect(await prisma.waMessage.findUniqueOrThrow({ where: { id: bad.message.id } })).toMatchObject({ status: "FAILED", errorKind: "permanent", errorCode: 131026 });
  });

  it("rate limit: one token sends one message per drain", async () => {
    const tpl = { kind: "template" as const, name: "maibook_test", language: "en", bodyParams: [] };
    await enqueueMessage(prisma, { to: "+447700900201", content: tpl });
    await enqueueMessage(prisma, { to: "+447700900202", content: tpl });
    const { calls, provider } = graphMock([ok("wamid.R1"), ok("wamid.R2")]);
    expect(await drain(provider, 1)).toMatchObject({ sent: 1, throttled: 1 });
    expect(calls).toHaveLength(1);
    expect(await drain(provider, 1)).toMatchObject({ sent: 1 });
    expect(calls).toHaveLength(2);
  });

  it("media bytes are uploaded first and stripped from the stored payload after sending", async () => {
    await post(inbound("wamid.IN-2", "919876543211", Math.floor(Date.now() / 1000)));
    await processWebhookEvents(prisma);
    const { calls, provider } = graphMock([() => Response.json({ id: "MEDIA-9" }), ok("wamid.DOC")]);
    const { message } = await enqueueMessage(prisma, { to: "+919876543211", content: { kind: "document", media: { base64: Buffer.from("%PDF-1.4").toString("base64"), mimeType: "application/pdf", filename: "r.pdf" }, filename: "r.pdf", caption: "Report" } });
    expect(await drain(provider)).toMatchObject({ sent: 1 });
    expect(calls.map((call) => call.url)).toEqual([`https://graph.mock.invalid/v23.0/${PNID}/media`, `https://graph.mock.invalid/v23.0/${PNID}/messages`]);
    expect(calls[1].body).toMatchObject({ type: "document", document: { id: "MEDIA-9", filename: "r.pdf" } });
    const stored = await prisma.waMessage.findUniqueOrThrow({ where: { id: message.id } });
    expect(JSON.stringify(stored.payload)).not.toContain("base64");
  });

  it("migration only added tables: existing WhatsApp tables are untouched", async () => {
    const tables = await prisma.$queryRaw<{ table_name: string }[]>`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'wa\\_%' ORDER BY 1`;
    expect(tables.map((row) => row.table_name)).toEqual(["wa_contacts", "wa_messages", "wa_outbox", "wa_status_events", "wa_webhook_events"]);
    expect(await prisma.whatsAppConnection.count()).toBe(0);
  });

  it("web chat: LID chat joins the phone chat, names resolve, pages load, bad rows are dropped not the batch", async () => {
    process.env.WHATSAPP_BRIDGE_TOKEN = "bridge-token-for-tests-123456";
    const internal = await import("@/app/api/internal/whatsapp/webhook/route");
    const chat = await import("./whatsapp-chat");
    const connection = await prisma.whatsAppConnection.create({ data: { name: "E2E-chat", sessionKey: "e2e-chat-session" } });
    const hook = (body: unknown) => internal.POST(new Request("http://127.0.0.1/api/internal/whatsapp/webhook", { method: "POST", body: JSON.stringify(body), headers: { authorization: "Bearer bridge-token-for-tests-123456", "content-type": "application/json" } }));
    const base = Date.UTC(2026, 10, 1, 8) / 1000;
    const rows = Array.from({ length: 70 }, (_, i) => ({ providerMessageId: `P${i}`, chatJid: "971500000001@s.whatsapp.net", fromMe: i % 2 === 0, body: `m${i}`, mediaType: "TEXT", timestamp: base + i, pushName: i % 2 ? "Ravi" : null }));
    const bad = { providerMessageId: "", chatJid: "x", fromMe: "no", timestamp: {} };
    expect((await hook({ sessionKey: "e2e-chat-session", event: "chat_messages", messages: [...rows, bad] })).status).toBe(200);
    expect(await prisma.whatsAppChatMessage.count({ where: { connectionId: connection.id } })).toBe(70);
    await hook({ sessionKey: "e2e-chat-session", event: "chat_messages", messages: [{ providerMessageId: "L1", chatJid: "123456789@lid", fromMe: false, body: "from lid", timestamp: base + 100, phoneJid: "971500000001@s.whatsapp.net" }] });
    const many = Array.from({ length: 600 }, (_, i) => ({ jid: `9725000${String(i).padStart(5, "0")}@s.whatsapp.net`, name: null }));
    expect((await hook({ sessionKey: "e2e-chat-session", event: "chats", chats: [...many, { jid: "120363000000000000@g.us", name: "Site team", isGroup: true }] })).status).toBe(200);
    await hook({ sessionKey: "e2e-chat-session", event: "chat_messages", messages: [{ providerMessageId: "G1", chatJid: "120363000000000000@g.us", isGroup: true, contactName: "Site team", fromMe: false, body: "hello all", timestamp: base + 50, pushName: "Asha" }, { providerMessageId: "U1", chatJid: "918888777766@s.whatsapp.net", fromMe: false, timestamp: base + 10, mediaType: "IMAGE" }] });
    const list = await chat.listConversations(connection.id);
    const ravi = list.find((item) => item.key === "971500000001@s.whatsapp.net")!;
    expect(ravi.jids.sort()).toEqual(["123456789@lid", "971500000001@s.whatsapp.net"]);
    expect(ravi.name).toBe("Ravi");
    expect(ravi.lastPreview).toBe("from lid");
    expect(list.find((item) => item.isGroup)?.name).toBe("Site team");
    expect(list.find((item) => item.key === "918888777766@s.whatsapp.net")?.name).toBe("+91 88887 77766");
    expect(list.some((item) => item.key.startsWith("9725000"))).toBe(false);
    // A saved contact name arrives later and wins over the push name; a bare number never replaces it.
    await chat.upsertChatMeta(connection.id, [{ jid: "971500000001@s.whatsapp.net", name: "Ravi Office" }]);
    await chat.upsertChatMeta(connection.id, [{ jid: "971500000001@s.whatsapp.net", name: "+971500000001" }]);
    expect((await chat.listConversations(connection.id)).find((item) => item.key === ravi.key)?.name).toBe("Ravi Office");
    const first = await chat.conversationMessages(connection.id, ravi.jids, { limit: 60 });
    expect(first.messages).toHaveLength(60);
    expect(first.more).toBe(true);
    expect(first.messages.at(-1)?.body).toBe("from lid");
    const older = await chat.conversationMessages(connection.id, ravi.jids, { before: first.messages[0].timestamp, limit: 60 });
    expect(older.messages.map((m) => m.body)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"]);
    expect(older.more).toBe(false);
    const group = await chat.conversationMessages(connection.id, ["120363000000000000@g.us"]);
    expect(group.messages[0].sender).toBe("Asha");
    expect(await chat.conversationJids(connection.id, ravi.key)).toHaveLength(2);    // Saved phone contacts: rename existing chats only (phone or mapped LID), never groups, never to a number, never create rows.
    const chatsBefore = await prisma.whatsAppChat.count({ where: { connectionId: connection.id } });
    const res = await hook({ sessionKey: "e2e-chat-session", event: "contacts", contacts: [
      { jid: "918888777766@s.whatsapp.net", name: "Uma Supplier" },
      { jid: "971500000001@s.whatsapp.net", name: "Ravi Kumar" },
      { jid: "120363000000000000@g.us", name: "Not a group name" },
      { jid: "919999000000@s.whatsapp.net", name: "Nobody" },
      { jid: "918888777766@s.whatsapp.net", name: "+91 88887 77766" },
      { jid: 5 },
    ] });
    expect(await res.json()).toMatchObject({ ok: true, renamed: 3 });
    expect(await prisma.whatsAppChat.count({ where: { connectionId: connection.id } })).toBe(chatsBefore);
    const named = await chat.listConversations(connection.id);
    expect(named.find((item) => item.key === "918888777766@s.whatsapp.net")?.name).toBe("Uma Supplier");
    expect(named.find((item) => item.key === ravi.key)?.name).toBe("Ravi Kumar");
    expect(named.find((item) => item.isGroup)?.name).toBe("Site team");
  });
});
