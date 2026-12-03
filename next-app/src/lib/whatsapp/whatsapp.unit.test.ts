import { describe, expect, it, vi } from "vitest";

import { BaileysProvider, type BaileysDeps, type StoredConnection } from "./baileys/provider";
import { CloudApiClient } from "./cloud/client";
import { buildMessagePayload } from "./cloud/payload";
import { cloudConfig, cloudHealthy, configHealth, DEFAULT_GRAPH_API_VERSION, readEnv, WhatsAppConfigError } from "./config";
import { controlView, mergeLinkedStatus, shouldInitiate } from "./connection";
import { classifyGraphError, classifyThrown, retryDelayMs, WhatsAppError } from "./errors";
import { maskPhone, PhoneError, toE164, toWaId } from "./phone";
import { TokenBucket } from "./rate-limit";
import { templateMessage } from "./templates";
import { nextStatus, parseWebhook, WebhookPayloadError } from "./webhook/parse";
import { bodyDigest, signBody, verifyChallenge, verifySignature } from "./webhook/signature";
import { isWithinServiceWindow, requiresTemplate, SERVICE_WINDOW_MS } from "./window";

const SECRET = "test-app-secret";
const FULL_ENV = { WHATSAPP_PHONE_NUMBER_ID: "123456789012345", WHATSAPP_ACCESS_TOKEN: "tok", WHATSAPP_APP_SECRET: SECRET, WHATSAPP_WEBHOOK_VERIFY_TOKEN: "verify-token-1234567890", WHATSAPP_CLOUD_ENABLED: "true" };

describe("webhook signature", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  it("accepts Meta's sha256 HMAC of the raw body", () => { expect(verifySignature(body, signBody(body, SECRET), SECRET)).toBe(true); });
  it("rejects a tampered body, wrong secret, or malformed header", () => {
    const header = signBody(body, SECRET);
    expect(verifySignature(body + " ", header, SECRET)).toBe(false);
    expect(verifySignature(body, header, "other")).toBe(false);
    expect(verifySignature(body, header.replace("sha256=", "sha1="), SECRET)).toBe(false);
    expect(verifySignature(body, "sha256=zz", SECRET)).toBe(false);
    expect(verifySignature(body, null, SECRET)).toBe(false);
    expect(verifySignature(body, header, "")).toBe(false);
  });
  it("answers the GET handshake only with the right verify token", () => {
    const ok = new URLSearchParams({ "hub.mode": "subscribe", "hub.verify_token": "verify-token-1234567890", "hub.challenge": "42" });
    expect(verifyChallenge(ok, "verify-token-1234567890")).toBe("42");
    expect(verifyChallenge(new URLSearchParams({ ...Object.fromEntries(ok), "hub.verify_token": "nope" }), "verify-token-1234567890")).toBeNull();
    expect(verifyChallenge(new URLSearchParams({ ...Object.fromEntries(ok), "hub.mode": "unsubscribe" }), "verify-token-1234567890")).toBeNull();
    expect(verifyChallenge(ok, "")).toBeNull();
  });
  it("dedupe key is stable for identical bodies", () => { expect(bodyDigest(body)).toBe(bodyDigest(body)); expect(bodyDigest(body)).not.toBe(bodyDigest(body + "x")); });
});

const change = (value: object) => ({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { display_phone_number: "919000000000", phone_number_id: "PNID" }, ...value } }] }] });

describe("webhook payload parsing", () => {
  it("parses inbound text with the contact name", () => {
    const parsed = parseWebhook(change({ contacts: [{ wa_id: "919876543210", profile: { name: "Ravi" } }], messages: [{ from: "919876543210", id: "wamid.IN1", timestamp: "1764500000", type: "text", text: { body: "hi" } }] }));
    expect(parsed.messages).toHaveLength(1);
    expect(parsed.messages[0]).toMatchObject({ wamid: "wamid.IN1", from: "919876543210", profileName: "Ravi", phoneNumberId: "PNID", kind: "TEXT", body: "hi" });
    expect(parsed.messages[0].at.toISOString()).toBe(new Date(1764500000 * 1000).toISOString());
  });
  it("parses media, buttons and unknown types", () => {
    const parsed = parseWebhook(change({ messages: [
      { from: "1", id: "a", timestamp: "1", type: "document", document: { id: "MEDIA", mime_type: "application/pdf", filename: "x.pdf", caption: "cap" } },
      { from: "1", id: "b", timestamp: "1", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "y", title: "Yes" } } },
      { from: "1", id: "c", timestamp: "1", type: "order" },
    ] }));
    expect(parsed.messages.map((m) => [m.kind, m.body, m.mediaId ?? null])).toEqual([["DOCUMENT", "cap", "MEDIA"], ["INTERACTIVE", "Yes", null], ["UNKNOWN", null, null]]);
  });
  it("parses sent/delivered/read/failed statuses with error details", () => {
    const parsed = parseWebhook(change({ statuses: [
      { id: "wamid.1", status: "delivered", timestamp: "2", recipient_id: "91" },
      { id: "wamid.1", status: "failed", timestamp: "3", recipient_id: "91", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "no WA" } }] },
      { id: "wamid.1", status: "deleted", timestamp: "4", recipient_id: "91" },
    ] }));
    expect(parsed.statuses.map((s) => s.status)).toEqual(["DELIVERED", "FAILED"]);
    expect(parsed.statuses[1]).toMatchObject({ errorCode: 131026, errorTitle: "Message undeliverable", errorDetail: "no WA" });
  });
  it("ignores other fields and rejects non-WhatsApp bodies", () => {
    expect(parseWebhook({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "message_template_status_update", value: {} }] }] }).ignoredFields).toEqual(["message_template_status_update"]);
    expect(() => parseWebhook({ object: "page", entry: [] })).toThrow(WebhookPayloadError);
  });
  it("status only moves forward; failed never overrides delivered or read", () => {
    expect(nextStatus("SENT", "DELIVERED")).toBe("DELIVERED");
    expect(nextStatus("READ", "DELIVERED")).toBe("READ");
    expect(nextStatus("DELIVERED", "SENT")).toBe("DELIVERED");
    expect(nextStatus("SENT", "FAILED")).toBe("FAILED");
    expect(nextStatus("DELIVERED", "FAILED")).toBe("DELIVERED");
    expect(nextStatus("FAILED", "SENT")).toBe("FAILED");
    expect(nextStatus("FAILED", "READ")).toBe("READ");
  });
});

describe("error classification", () => {
  const graph = (code: number, message = "x") => ({ error: { message, code, fbtrace_id: "T" } });
  it.each([
    [429, graph(130429), "rate_limit"], [400, graph(131056), "rate_limit"], [400, graph(4), "rate_limit"], [400, graph(80007), "rate_limit"],
    [400, graph(131047), "window"], [401, graph(190), "auth"], [403, graph(10), "auth"], [400, graph(200), "auth"],
    [500, graph(1), "transient"], [503, null, "transient"], [400, graph(131000), "transient"],
    [400, graph(131026), "permanent"], [400, graph(100), "permanent"], [404, graph(132001), "permanent"],
  ])("HTTP %i %j → %s", (status, body, kind) => {
    const error = classifyGraphError(status, body);
    expect(error.kind).toBe(kind);
    expect(error.retryable).toBe(kind === "rate_limit" || kind === "transient");
  });
  it("uses Retry-After and caps backoff", () => {
    expect(classifyGraphError(429, graph(130429), "7").details.retryAfterMs).toBe(7000);
    expect(retryDelayMs(1, classifyGraphError(429, graph(130429), "7"))).toBe(7000);
    const transient = new WhatsAppError("x", "transient");
    expect(retryDelayMs(1, transient, () => 0)).toBe(2500);
    expect(retryDelayMs(2, transient, () => 1)).toBe(10_000);
    expect(retryDelayMs(30, transient, () => 1)).toBe(30 * 60_000);
    expect(retryDelayMs(1, new WhatsAppError("x", "rate_limit"), () => 1)).toBe(30_000);
  });
  it("treats network errors as transient", () => { expect(classifyThrown(new TypeError("fetch failed")).kind).toBe("transient"); });
});

describe("phone normalisation", () => {
  it.each([
    ["+91 98765 43210", "+919876543210"], ["09876543210", "+919876543210"], ["9876543210", "+919876543210"], ["919876543210", "+919876543210"],
    ["0091 98765-43210", "+919876543210"], ["+971 50 123 4567", "+971501234567"], ["(+44) 7700 900123", "+447700900123"],
  ])("%s → %s", (input, expected) => { expect(toE164(input)).toBe(expected); });
  it("uses another default country code", () => { expect(toE164("501234567", "971")).toBe("+971501234567"); });
  it.each(["", "abc", "+91 12345 67890", "+12", "+1234567890123456"])("rejects %j", (input) => { expect(() => toE164(input)).toThrow(PhoneError); });
  it("wa_id and masking", () => { expect(toWaId("+919876543210")).toBe("919876543210"); expect(maskPhone("+919876543210")).toBe("+••••••••3210"); });
});

describe("24h customer-service window", () => {
  const now = new Date("2026-11-30T18:00:00Z");
  it("open within 24h of the last inbound message", () => {
    expect(isWithinServiceWindow(new Date(now.getTime() - 60 * 60_000), now)).toBe(true);
    expect(isWithinServiceWindow(new Date(now.getTime() - SERVICE_WINDOW_MS + 30_000), now)).toBe(false); // safety margin
    expect(isWithinServiceWindow(new Date(now.getTime() - SERVICE_WINDOW_MS - 1), now)).toBe(false);
    expect(isWithinServiceWindow(null, now)).toBe(false);
  });
  it("templates are always allowed, free-form needs the window", () => {
    expect(requiresTemplate("template", null, now)).toBe(false);
    expect(requiresTemplate("text", null, now)).toBe(true);
    expect(requiresTemplate("document", new Date(now.getTime() - 1000), now)).toBe(false);
  });
});

describe("config", () => {
  it("reports presence only, never values", () => {
    const health = configHealth({ ...FULL_ENV, WHATSAPP_ACCESS_TOKEN: "" });
    expect(health.find((item) => item.name === "WHATSAPP_ACCESS_TOKEN")).toMatchObject({ set: false, required: true });
    expect(health.find((item) => item.name === "WHATSAPP_APP_SECRET")).toMatchObject({ set: true });
    expect(JSON.stringify(health)).not.toContain(SECRET);
    expect(cloudHealthy(FULL_ENV)).toBe(true);
    expect(cloudHealthy({ ...FULL_ENV, WHATSAPP_CLOUD_ENABLED: "false" })).toBe(false);
  });
  it("names every missing variable", () => {
    try { cloudConfig({}); throw new Error("expected"); }
    catch (error) { expect(error).toBeInstanceOf(WhatsAppConfigError); expect((error as WhatsAppConfigError).missing).toEqual(["WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_WEBHOOK_VERIFY_TOKEN"]); }
  });
  it("pins the Graph API version and validates overrides", () => {
    expect(cloudConfig(FULL_ENV).graphApiVersion).toBe(DEFAULT_GRAPH_API_VERSION);
    expect(cloudConfig({ ...FULL_ENV, WHATSAPP_GRAPH_API_VERSION: "v24.0" }).graphApiVersion).toBe("v24.0");
    expect(() => readEnv({ WHATSAPP_GRAPH_API_VERSION: "latest" })).toThrow(WhatsAppConfigError);
    expect(() => readEnv({ WHATSAPP_WEBHOOK_VERIFY_TOKEN: "short" })).toThrow(WhatsAppConfigError);
  });
});

describe("templates and payloads", () => {
  it("checks template names and parameter counts", () => {
    expect(templateMessage("maibook_test")).toEqual({ kind: "template", name: "maibook_test", language: "en", bodyParams: [] });
    expect(() => templateMessage("nope")).toThrow(/Unknown/);
    expect(() => templateMessage("maibook_session_open", [])).toThrow(/needs 1/);
    expect(() => templateMessage("maibook_session_open", ["a\nb"])).toThrow(/single-line/);
    expect(() => templateMessage("maibook_report_ready", ["a", "b", "c"])).toThrow(/document header/);
  });
  it("builds Graph API message bodies", () => {
    expect(buildMessagePayload("919876543210", { kind: "text", body: "hi" })).toEqual({ messaging_product: "whatsapp", recipient_type: "individual", to: "919876543210", type: "text", text: { body: "hi", preview_url: false } });
    expect(buildMessagePayload("91", { kind: "document", media: { base64: "AA==", mimeType: "application/pdf", filename: "r.pdf" }, filename: "r.pdf", caption: "c" }, "MID")).toMatchObject({ type: "document", document: { id: "MID", filename: "r.pdf", caption: "c" } });
    expect(buildMessagePayload("91", { kind: "image", media: { link: "https://x/y.png" } })).toMatchObject({ image: { link: "https://x/y.png" } });
    const template = buildMessagePayload("91", templateMessage("maibook_report_ready", ["A", "B", "C"], { mediaId: "M1", filename: "r.pdf" }));
    expect(template).toMatchObject({ type: "template", template: { name: "maibook_report_ready", language: { code: "en" }, components: [{ type: "header", parameters: [{ type: "document", document: { id: "M1", filename: "r.pdf" } }] }, { type: "body", parameters: [{ type: "text", text: "A" }, { type: "text", text: "B" }, { type: "text", text: "C" }] }] } });
  });
});

describe("cloud client (mocked fetch, no network)", () => {
  const config = { graphBaseUrl: "https://graph.test", graphApiVersion: "v23.0", phoneNumberId: "PNID", accessToken: "TOKEN" };
  it("posts to the pinned version and returns the wamid", async () => {
    const fetchMock = vi.fn(async () => Response.json({ messages: [{ id: "wamid.OK" }] }));
    const id = await new CloudApiClient(config, fetchMock).sendMessage({ to: "1" });
    expect(id).toBe("wamid.OK");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://graph.test/v23.0/PNID/messages");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer TOKEN");
  });
  it("raises typed errors", async () => {
    const limited = vi.fn(async () => new Response(JSON.stringify({ error: { code: 130429, message: "Rate limit" } }), { status: 429, headers: { "retry-after": "3" } }));
    await expect(new CloudApiClient(config, limited).sendMessage({})).rejects.toMatchObject({ kind: "rate_limit", details: { retryAfterMs: 3000 } });
    const down = vi.fn(async () => { throw new TypeError("fetch failed"); });
    await expect(new CloudApiClient(config, down).sendMessage({})).rejects.toMatchObject({ kind: "transient" });
  });
  it("uploads media as multipart", async () => {
    const fetchMock = vi.fn(async () => Response.json({ id: "MEDIA1" }));
    expect(await new CloudApiClient(config, fetchMock).uploadMedia(Buffer.from("pdf"), "application/pdf", "r.pdf")).toBe("MEDIA1");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://graph.test/v23.0/PNID/media");
    expect(init.body).toBeInstanceOf(FormData);
  });
});

describe("token bucket", () => {
  it("limits per second and refills", () => {
    let t = 0;
    const bucket = new TokenBucket(2, 2, () => t);
    expect([bucket.tryTake(), bucket.tryTake(), bucket.tryTake()]).toEqual([true, true, false]);
    expect(bucket.waitMs()).toBe(500);
    t = 500;
    expect(bucket.tryTake()).toBe(true);
  });
});

describe("connection control state machine", () => {
  const linked = (status: Parameters<typeof controlView>[0]["status"], extra: Partial<Parameters<typeof controlView>[0]> = {}) => controlView({ provider: "baileys", status, qr: null, deliveryEnabled: true, configured: true, ...extra });
  it("linked device: Login when disconnected, QR when ready, Connected + Logout when connected", () => {
    expect(linked("DISCONNECTED")).toMatchObject({ state: "disconnected", login: true, logout: false });
    expect(linked("FAILED")).toMatchObject({ state: "failed", login: true });
    expect(linked("FAILED", { lastError: "WhatsApp client outdated (405): WhatsApp rejected Web version 2.3000.1" })).toMatchObject({ state: "failed", label: "WhatsApp outdated" });
    expect(linked("INITIALIZING")).toMatchObject({ state: "initiating", login: true, qr: false });
    expect(linked("QR_READY")).toMatchObject({ state: "initiating", qr: false }); // spinner until a QR string exists
    expect(linked("QR_READY", { qr: "2@abc" })).toMatchObject({ state: "qr_ready", qr: true });
    expect(linked("CONNECTED")).toMatchObject({ state: "connected", login: false, logout: true });
    expect(linked("UNREACHABLE")).toMatchObject({ state: "unreachable", login: false, logout: false });
  });
  it("linked device is off when delivery is disabled or the bridge is not set", () => {
    expect(linked("CONNECTED", { deliveryEnabled: false })).toMatchObject({ state: "disabled", login: false, logout: false });
    expect(linked("DISCONNECTED", { configured: false })).toMatchObject({ state: "disabled" });
  });
  it("cloud: Connected or Not configured from config health, never QR or logout", () => {
    expect(controlView({ provider: "cloud", status: "CONNECTED", deliveryEnabled: true, configured: true })).toMatchObject({ state: "connected", logout: false, qr: false, login: false });
    expect(controlView({ provider: "cloud", status: "NOT_CONFIGURED", deliveryEnabled: false, configured: false })).toMatchObject({ state: "not_configured", login: false });
  });
  it("only initiates from disconnected or failed", () => {
    expect(shouldInitiate(linked("DISCONNECTED"))).toBe(true);
    expect(shouldInitiate(linked("FAILED"))).toBe(true);
    expect(shouldInitiate(linked("QR_READY", { qr: "x" }))).toBe(false);
    expect(shouldInitiate(linked("INITIALIZING"))).toBe(false);
  });
  it("live bridge status wins over a stale row", () => {
    expect(mergeLinkedStatus("CONNECTED", "DISCONNECTED")).toBe("DISCONNECTED");
    expect(mergeLinkedStatus("DISCONNECTED", "CONNECTED")).toBe("CONNECTED");
    expect(mergeLinkedStatus("QR_READY", "QR_READY")).toBe("QR_READY");
    expect(mergeLinkedStatus("CONNECTED", "UNREACHABLE")).toBe("UNREACHABLE");
    expect(mergeLinkedStatus("INITIALIZING", "DISCONNECTED")).toBe("DISCONNECTED");
    expect(mergeLinkedStatus("QR_READY", "DISCONNECTED")).toBe("DISCONNECTED");
  });
});

describe("Baileys adapter over the existing bridge (mocks only)", () => {
  const env = { WHATSAPP_DELIVERY_ENABLED: "true", WHATSAPP_BRIDGE_URL: "http://bridge.test", WHATSAPP_BRIDGE_TOKEN: "t" };
  function setup(row: Partial<StoredConnection> = {}, overrides: Partial<BaileysDeps> = {}) {
    const state: StoredConnection = { id: "c1", sessionKey: "s1", status: "DISCONNECTED", qrCode: null, phoneNumber: null, lastError: null, ...row };
    const deps: BaileysDeps = {
      primaryConnection: vi.fn(async () => ({ ...state })),
      updateConnection: vi.fn(async (_id, data) => { Object.assign(state, data); }),
      initialize: vi.fn(async () => ({ status: "INITIALIZING" })),
      logout: vi.fn(async () => ({})),
      liveStatus: vi.fn(async () => state.status),
      send: vi.fn(async () => ({ messageId: "BAE5" })),
      env, ...overrides,
    };
    return { state, deps, provider: new BaileysProvider(deps) };
  }
  it("login sets INITIALIZING, clears the QR and calls the bridge initialize once", async () => {
    const { state, deps, provider } = setup({ qrCode: "old" });
    await provider.login();
    expect(deps.initialize).toHaveBeenCalledWith("s1");
    expect(state).toMatchObject({ status: "INITIALIZING", qrCode: null, lastError: null });
  });
  it("login does nothing while a login is running or already connected", async () => {
    for (const status of ["QR_READY", "INITIALIZING", "CONNECTED"] as const) {
      const { deps, provider } = setup({ status });
      await provider.login();
      expect(deps.initialize).not.toHaveBeenCalled();
    }
  });
  it("login re-initiates a stale INITIALIZING row the bridge no longer holds", async () => {
    const { deps, provider } = setup({ status: "INITIALIZING" }, { liveStatus: vi.fn(async () => "DISCONNECTED") });
    await provider.login();
    expect(deps.initialize).toHaveBeenCalledWith("s1");
  });
  it("login failure is recorded like the existing action", async () => {
    const { state, provider } = setup({}, { initialize: vi.fn(async () => { throw new Error("bridge down"); }) });
    await expect(provider.login()).rejects.toMatchObject({ kind: "transient" });
    expect(state).toMatchObject({ status: "DISCONNECTED", lastError: "bridge down" });
  });
  it("login is refused when delivery is off", async () => {
    const { deps, provider } = setup({}, { env: { ...env, WHATSAPP_DELIVERY_ENABLED: "false" } });
    await expect(provider.login()).rejects.toMatchObject({ kind: "config" });
    expect(deps.initialize).not.toHaveBeenCalled();
  });
  it("connection exposes the QR only while QR_READY and follows the live status", async () => {
    expect(await setup({ status: "QR_READY", qrCode: "2@q" }).provider.connection()).toMatchObject({ status: "QR_READY", qr: "2@q" });
    expect(await setup({ status: "CONNECTED", qrCode: "2@q" }).provider.connection()).toMatchObject({ status: "CONNECTED", qr: null });
    expect(await setup({ status: "CONNECTED" }, { liveStatus: vi.fn(async () => { throw new Error("x"); }) }).provider.connection()).toMatchObject({ status: "UNREACHABLE" });
    expect(await setup({}, { env: {} }).provider.connection()).toMatchObject({ status: "DISABLED" });
  });
  it("logout calls the bridge and clears number and QR even if the bridge errors", async () => {
    const { state, deps, provider } = setup({ status: "CONNECTED", phoneNumber: "9198", qrCode: "q" }, { logout: vi.fn(async () => { throw new Error("gone"); }) });
    await provider.logout();
    expect(deps.logout).toHaveBeenCalledWith("s1");
    expect(state).toMatchObject({ status: "DISCONNECTED", phoneNumber: null, qrCode: null });
  });
  it("logout also clears this connection's cached chats", async () => {
    const clearChats = vi.fn(async () => ({}));
    const { provider } = setup({ status: "CONNECTED", phoneNumber: "9198" }, { clearChats });
    await provider.logout();
    expect(clearChats).toHaveBeenCalledWith("c1");
  });
  it("sends text through the bridge and refuses templates", async () => {
    const { deps, provider } = setup({ status: "CONNECTED" });
    expect(await provider.send("+919876543210", { kind: "text", body: "x" })).toEqual({ providerMessageId: "BAE5" });
    expect(deps.send).toHaveBeenCalledWith("s1", { recipient: "919876543210", text: "x" });
    await expect(provider.send("+919876543210", templateMessage("maibook_test"))).rejects.toMatchObject({ kind: "permanent" });
  });
});
