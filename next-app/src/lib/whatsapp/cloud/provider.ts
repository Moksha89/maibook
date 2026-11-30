import { cloudHealthy, readEnv, type CloudConfig } from "../config";
import { toWaId } from "../phone";
import type { ConnectionSnapshot, OutboundContent, SendResult, WhatsAppProvider } from "../types";
import { CloudApiClient } from "./client";
import { buildMessagePayload, mediaToUpload } from "./payload";

/** Official WhatsApp Cloud API (Meta Graph API) provider. Primary provider. */
export class CloudProvider implements WhatsAppProvider {
  readonly id = "cloud" as const;
  readonly enforcesServiceWindow = true;
  readonly supportsQrLogin = false;
  constructor(private readonly config: CloudConfig, private readonly client = new CloudApiClient(config), private readonly env: Record<string, string | undefined> = process.env) {}

  async connection(): Promise<ConnectionSnapshot> {
    const configured = cloudHealthy(this.env);
    const enabled = readEnv(this.env).WHATSAPP_CLOUD_ENABLED;
    return { provider: "cloud", status: configured ? "CONNECTED" : "NOT_CONFIGURED", deliveryEnabled: enabled, configured };
  }

  async send(toE164: string, content: OutboundContent): Promise<SendResult> {
    const upload = mediaToUpload(content);
    const mediaId = upload ? await this.client.uploadMedia(Buffer.from(upload.base64, "base64"), upload.mimeType, upload.filename) : undefined;
    const providerMessageId = await this.client.sendMessage(buildMessagePayload(toWaId(toE164, this.config.defaultCountryCode), content, mediaId));
    return { providerMessageId, mediaId };
  }
}
