import type { ProviderId } from "./config";

/** Media is sent either by a public HTTPS link, a Meta media id, or bytes uploaded at send time. */
export type MediaSource = { link: string } | { mediaId: string } | { base64: string; mimeType: string; filename: string };

export type OutboundContent =
  | { kind: "text"; body: string; previewUrl?: boolean }
  | { kind: "template"; name: string; language?: string; bodyParams?: string[]; headerDocument?: MediaSource & { filename?: string } }
  | { kind: "image"; media: MediaSource; caption?: string }
  | { kind: "document"; media: MediaSource; filename: string; caption?: string };

export type OutboundKind = OutboundContent["kind"];

export interface SendResult { providerMessageId: string; mediaId?: string }

/** One shape for every provider. Values the UI shows; never secrets. */
export type ConnectionStatus = "NOT_CONFIGURED" | "DISABLED" | "DISCONNECTED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "FAILED" | "UNREACHABLE";

export interface ConnectionSnapshot {
  provider: ProviderId;
  status: ConnectionStatus;
  /** Raw QR string from the linked-device bridge, only while status is QR_READY. */
  qr?: string | null;
  phoneNumber?: string | null;
  lastError?: string | null;
  deliveryEnabled: boolean;
  configured: boolean;
}

export interface WhatsAppProvider {
  readonly id: ProviderId;
  /** True when the provider can only send templates outside the 24h window (Cloud API). */
  readonly enforcesServiceWindow: boolean;
  readonly supportsQrLogin: boolean;
  connection(): Promise<ConnectionSnapshot>;
  send(toE164: string, content: OutboundContent): Promise<SendResult>;
  login?(): Promise<void>;
  logout?(): Promise<void>;
}
