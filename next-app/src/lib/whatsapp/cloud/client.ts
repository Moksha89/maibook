import type { CloudConfig } from "../config";
import { classifyGraphError, classifyThrown, WhatsAppError } from "../errors";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Thin Graph API client. One request per call; retries belong to the outbox, not here. */
export class CloudApiClient {
  constructor(private readonly config: Pick<CloudConfig, "graphBaseUrl" | "graphApiVersion" | "phoneNumberId" | "accessToken">, private readonly fetchImpl: FetchLike = fetch, private readonly timeoutMs = 20_000) {}

  private url(path: string) { return `${this.config.graphBaseUrl}/${this.config.graphApiVersion}/${path.replace(/^\//, "")}`; }

  private async request<T>(path: string, init: RequestInit): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(this.url(path), { ...init, headers: { authorization: `Bearer ${this.config.accessToken}`, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(this.timeoutMs) });
    } catch (error) { throw classifyThrown(error); }
    const body = await response.json().catch(() => null);
    if (!response.ok) throw classifyGraphError(response.status, body, response.headers.get("retry-after"));
    return body as T;
  }

  /** POST /{phone-number-id}/messages → wamid. */
  async sendMessage(payload: Record<string, unknown>): Promise<string> {
    const body = await this.request<{ messages?: { id?: string }[] }>(`${this.config.phoneNumberId}/messages`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    const id = body?.messages?.[0]?.id;
    if (!id) throw new WhatsAppError("Graph API accepted the message but returned no message id.", "transient");
    return id;
  }

  /** POST /{phone-number-id}/media (multipart) → media id. */
  async uploadMedia(bytes: Buffer, mimeType: string, filename: string): Promise<string> {
    const form = new FormData();
    form.set("messaging_product", "whatsapp");
    form.set("type", mimeType);
    form.set("file", new Blob([new Uint8Array(bytes)], { type: mimeType }), filename);
    const body = await this.request<{ id?: string }>(`${this.config.phoneNumberId}/media`, { method: "POST", body: form });
    if (!body?.id) throw new WhatsAppError("Graph API returned no media id.", "transient");
    return body.id;
  }

  /** GET /{phone-number-id}?fields=... - read-only health probe used by the status page on demand. */
  async phoneNumberInfo() {
    return this.request<{ display_phone_number?: string; verified_name?: string; quality_rating?: string }>(`${this.config.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, { method: "GET" });
  }
}
