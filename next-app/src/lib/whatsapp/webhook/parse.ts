import { z } from "zod";

/** Subset of the Cloud API webhook (object=whatsapp_business_account, field=messages) Maibook uses. Unknown fields pass through. */
const errorSchema = z.object({ code: z.number().optional(), title: z.string().optional(), message: z.string().optional(), error_data: z.object({ details: z.string().optional() }).loose().optional() }).loose();
const mediaSchema = z.object({ id: z.string().optional(), mime_type: z.string().optional(), sha256: z.string().optional(), caption: z.string().optional(), filename: z.string().optional() }).loose();
const messageSchema = z.object({
  from: z.string(),
  id: z.string(),
  timestamp: z.string(),
  type: z.string(),
  text: z.object({ body: z.string() }).loose().optional(),
  image: mediaSchema.optional(), document: mediaSchema.optional(), audio: mediaSchema.optional(), video: mediaSchema.optional(), sticker: mediaSchema.optional(),
  button: z.object({ text: z.string().optional(), payload: z.string().optional() }).loose().optional(),
  interactive: z.object({ type: z.string().optional(), button_reply: z.object({ id: z.string(), title: z.string() }).loose().optional(), list_reply: z.object({ id: z.string(), title: z.string() }).loose().optional() }).loose().optional(),
  reaction: z.object({ message_id: z.string().optional(), emoji: z.string().optional() }).loose().optional(),
  context: z.object({ id: z.string().optional(), from: z.string().optional() }).loose().optional(),
  errors: z.array(errorSchema).optional(),
}).loose();
const statusSchema = z.object({
  id: z.string(),
  status: z.enum(["sent", "delivered", "read", "failed", "deleted", "warning"]),
  timestamp: z.string(),
  recipient_id: z.string(),
  errors: z.array(errorSchema).optional(),
  conversation: z.object({ id: z.string().optional(), origin: z.object({ type: z.string().optional() }).loose().optional(), expiration_timestamp: z.string().optional() }).loose().optional(),
  pricing: z.object({ billable: z.boolean().optional(), category: z.string().optional() }).loose().optional(),
}).loose();
const valueSchema = z.object({
  messaging_product: z.literal("whatsapp").optional(),
  metadata: z.object({ display_phone_number: z.string().optional(), phone_number_id: z.string() }).loose(),
  contacts: z.array(z.object({ wa_id: z.string(), profile: z.object({ name: z.string().optional() }).loose().optional() }).loose()).optional(),
  messages: z.array(messageSchema).optional(),
  statuses: z.array(statusSchema).optional(),
  errors: z.array(errorSchema).optional(),
}).loose();
export const webhookSchema = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.object({ id: z.string(), changes: z.array(z.object({ field: z.string(), value: z.unknown() }).loose()) }).loose()),
});

export type InboundKind = "TEXT" | "IMAGE" | "DOCUMENT" | "AUDIO" | "VIDEO" | "STICKER" | "LOCATION" | "CONTACTS" | "INTERACTIVE" | "BUTTON" | "REACTION" | "UNKNOWN";
export interface InboundMessage { wamid: string; from: string; profileName?: string; phoneNumberId: string; at: Date; kind: InboundKind; body: string | null; mediaId?: string; mimeType?: string; filename?: string; contextWamid?: string; raw: unknown }
export type StatusValue = "SENT" | "DELIVERED" | "READ" | "FAILED";
export interface StatusUpdate { wamid: string; status: StatusValue; recipient: string; phoneNumberId: string; at: Date; errorCode?: number; errorTitle?: string; errorDetail?: string; raw: unknown }
export interface ParsedWebhook { messages: InboundMessage[]; statuses: StatusUpdate[]; ignoredFields: string[] }

const KIND: Record<string, InboundKind> = { text: "TEXT", image: "IMAGE", document: "DOCUMENT", audio: "AUDIO", voice: "AUDIO", video: "VIDEO", sticker: "STICKER", location: "LOCATION", contacts: "CONTACTS", interactive: "INTERACTIVE", button: "BUTTON", reaction: "REACTION" };
const at = (seconds: string) => new Date(Number(seconds) * 1000);

export class WebhookPayloadError extends Error {}

/** Parses a verified webhook body into inbound messages and status updates. Throws WebhookPayloadError on a non-WhatsApp body. */
export function parseWebhook(body: unknown): ParsedWebhook {
  const parsed = webhookSchema.safeParse(body);
  if (!parsed.success) throw new WebhookPayloadError("Not a WhatsApp Business Account webhook.");
  const result: ParsedWebhook = { messages: [], statuses: [], ignoredFields: [] };
  for (const entry of parsed.data.entry) for (const change of entry.changes) {
    if (change.field !== "messages") { result.ignoredFields.push(change.field); continue; }
    const value = valueSchema.safeParse(change.value);
    if (!value.success) { result.ignoredFields.push("messages:invalid"); continue; }
    const phoneNumberId = value.data.metadata.phone_number_id;
    const names = new Map((value.data.contacts ?? []).map((contact) => [contact.wa_id, contact.profile?.name]));
    for (const message of value.data.messages ?? []) {
      const media = message.image ?? message.document ?? message.audio ?? message.video ?? message.sticker;
      const body = message.text?.body ?? message.button?.text ?? message.interactive?.button_reply?.title ?? message.interactive?.list_reply?.title ?? message.reaction?.emoji ?? media?.caption ?? null;
      result.messages.push({ wamid: message.id, from: message.from, profileName: names.get(message.from) ?? undefined, phoneNumberId, at: at(message.timestamp), kind: KIND[message.type] ?? "UNKNOWN", body, mediaId: media?.id, mimeType: media?.mime_type, filename: media?.filename, contextWamid: message.context?.id, raw: message });
    }
    for (const status of value.data.statuses ?? []) {
      if (status.status === "deleted" || status.status === "warning") continue;
      const error = status.errors?.[0];
      result.statuses.push({ wamid: status.id, status: status.status.toUpperCase() as StatusValue, recipient: status.recipient_id, phoneNumberId, at: at(status.timestamp), errorCode: error?.code, errorTitle: error?.title, errorDetail: error?.error_data?.details ?? error?.message, raw: status });
    }
  }
  return result;
}

/** Status only moves forward (sent → delivered → read). Failed applies unless the message was already delivered or read. */
const RANK: Record<string, number> = { QUEUED: 0, SENDING: 1, SENT: 2, DELIVERED: 3, READ: 4, FAILED: -1, RECEIVED: 0 };
export function nextStatus(current: string, incoming: StatusValue): string {
  if (incoming === "FAILED") return (RANK[current] ?? 0) >= RANK.DELIVERED ? current : "FAILED";
  if (current === "FAILED") return incoming === "DELIVERED" || incoming === "READ" ? incoming : current;
  return (RANK[incoming] ?? 0) > (RANK[current] ?? 0) ? incoming : current;
}
