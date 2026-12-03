import { readEnv } from "../config";
import { mergeLinkedStatus } from "../connection";
import { WhatsAppError } from "../errors";
import type { MediaSource, ConnectionSnapshot, ConnectionStatus, OutboundContent, SendResult, WhatsAppProvider } from "../types";

/**
 * Linked-device adapter over the EXISTING private Baileys bridge (lib/services/whatsapp-bridge.ts and the
 * "Primary" whatsapp_connections row). It reuses the bridge's endpoints and states as they are; it does not
 * replace or change the bridge. Everything it touches is injected so tests run against mocks only.
 */
export interface StoredConnection { id: string; sessionKey: string; status: "DISCONNECTED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "FAILED"; qrCode: string | null; phoneNumber: string | null; lastError: string | null }

export interface BaileysDeps {
  /** Finds or creates the "Primary" connection row (same upsert the existing /whatsapp actions use). */
  primaryConnection(): Promise<StoredConnection>;
  updateConnection(id: string, data: Partial<Omit<StoredConnection, "id" | "sessionKey">> & { qrExpiresAt?: Date | null }): Promise<void>;
  initialize(sessionKey: string): Promise<unknown>;
  logout(sessionKey: string): Promise<unknown>;
  /** Removes the cached chat list and messages of this connection (called after logout). */
  clearChats?(connectionId: string): Promise<unknown>;
  /** Live status from the bridge /health, or "UNREACHABLE". */
  liveStatus(sessionKey: string): Promise<string>;
  send(sessionKey: string, payload: { recipient: string; text?: string; imageBase64?: string; imageFilename?: string; documentBase64?: string; documentFilename?: string; documentMimetype?: string }): Promise<{ messageId?: string }>;
  env?: Record<string, string | undefined>;
}

export class BaileysProvider implements WhatsAppProvider {
  readonly id = "baileys" as const;
  readonly enforcesServiceWindow = false;
  readonly supportsQrLogin = true;
  constructor(private readonly deps: BaileysDeps) {}

  private settings() {
    const env = readEnv(this.deps.env ?? process.env);
    return { deliveryEnabled: env.WHATSAPP_DELIVERY_ENABLED, configured: Boolean(env.WHATSAPP_BRIDGE_URL && env.WHATSAPP_BRIDGE_TOKEN) };
  }

  async connection(): Promise<ConnectionSnapshot> {
    const { deliveryEnabled, configured } = this.settings();
    const row = await this.deps.primaryConnection();
    if (!configured || !deliveryEnabled) return { provider: "baileys", status: "DISABLED", deliveryEnabled, configured, phoneNumber: row.phoneNumber, lastError: row.lastError };
    const live = await this.deps.liveStatus(row.sessionKey).catch(() => "UNREACHABLE");
    const status: ConnectionStatus = mergeLinkedStatus(row.status, live);
    return { provider: "baileys", status, qr: status === "QR_READY" ? row.qrCode : null, phoneNumber: row.phoneNumber, lastError: row.lastError, deliveryEnabled, configured };
  }

  /** Initiate: mirrors the existing initializeWhatsAppAction (INITIALIZING, clear QR, call bridge, record failure). */
  async login() {
    const { deliveryEnabled, configured } = this.settings();
    if (!configured || !deliveryEnabled) throw new WhatsAppError("Linked-device delivery is off.", "config");
    const row = await this.deps.primaryConnection();
    const live = await this.deps.liveStatus(row.sessionKey).catch(() => "UNREACHABLE");
    const current = mergeLinkedStatus(row.status, live);
    if (current === "CONNECTED" || current === "INITIALIZING" || current === "QR_READY") return;
    await this.deps.updateConnection(row.id, { status: "INITIALIZING", lastError: null, qrCode: null });
    try { await this.deps.initialize(row.sessionKey); }
    catch (error) {
      await this.deps.updateConnection(row.id, { status: "DISCONNECTED", lastError: error instanceof Error ? error.message : "Bridge initialization failed." });
      throw new WhatsAppError(error instanceof Error ? error.message : "Bridge initialization failed.", "transient");
    }
  }

  /** Logout: mirrors the existing logoutWhatsAppAction. */
  async logout() {
    const row = await this.deps.primaryConnection();
    try { await this.deps.logout(row.sessionKey); } catch { /* bridge may already be logged out */ }
    await this.deps.updateConnection(row.id, { status: "DISCONNECTED", phoneNumber: null, qrCode: null, qrExpiresAt: null });
    await this.deps.clearChats?.(row.id);
  }

  async send(toE164: string, content: OutboundContent): Promise<SendResult> {
    const row = await this.deps.primaryConnection();
    if (row.status !== "CONNECTED") throw new WhatsAppError("Linked device is not connected.", "transient");
    const recipient = toE164.replace(/^\+/, "");
    const inline = (media: MediaSource) => { if (!("base64" in media) || !media.base64) throw new WhatsAppError("Linked device only sends inline media bytes.", "permanent"); return media.base64; };
    let payload: Parameters<BaileysDeps["send"]>[1];
    if (content.kind === "text") payload = { recipient, text: content.body };
    else if (content.kind === "image") payload = { recipient, text: content.caption, imageBase64: inline(content.media), imageFilename: "filename" in content.media ? content.media.filename : "image.png" };
    else if (content.kind === "document") payload = { recipient, text: content.caption, documentBase64: inline(content.media), documentFilename: content.filename, documentMimetype: "mimeType" in content.media ? content.media.mimeType : "application/pdf" };
    else throw new WhatsAppError("Templates are a Cloud API feature; the linked device cannot send them.", "permanent");
    const result = await this.deps.send(row.sessionKey, payload);
    if (!result.messageId) throw new WhatsAppError("Bridge returned no message id.", "transient");
    return { providerMessageId: result.messageId };
  }
}
