import type { WhatsAppChatAck, WhatsAppChatMediaType } from "@prisma/client";

export type ChatMessageInput = {
  providerMessageId: string;
  chatJid: string;
  contactName?: string | null;
  isGroup?: boolean;
  fromMe: boolean;
  body?: string | null;
  mediaType?: WhatsAppChatMediaType | string | null;
  mediaFilename?: string | null;
  ack?: WhatsAppChatAck | string | null;
  timestamp: string | number | Date;
  pushName?: string | null;
  phoneJid?: string | null;
  participant?: string | null;
};

export const MEDIA_TYPES = ["TEXT", "IMAGE", "VIDEO", "AUDIO", "DOCUMENT", "STICKER", "LOCATION", "CONTACT", "UNKNOWN"] as const;
export const ACKS = ["PENDING", "SENT", "DELIVERED", "READ", "FAILED"] as const;

export function digitsOfJid(jid: string) {
  return String(jid || "").split("@")[0].split(":")[0];
}

/** Map a stored phone/recipient (+91… or raw digits) to a WhatsApp user jid. */
export function chatJidFromRecipient(recipient: string) {
  const digits = String(recipient || "").replace(/\D/g, "");
  return digits ? `${digits}@s.whatsapp.net` : "";
}

export function isGroupJid(jid: string) {
  return String(jid || "").endsWith("@g.us");
}

export function asMediaType(value: string | null | undefined): WhatsAppChatMediaType {
  const upper = String(value || "TEXT").toUpperCase();
  return (MEDIA_TYPES as readonly string[]).includes(upper) ? upper as WhatsAppChatMediaType : "UNKNOWN";
}

export function asAck(value: string | null | undefined, fromMe: boolean): WhatsAppChatAck {
  const raw = String(value || "").toUpperCase();
  if (raw === "SERVER_ACK" || raw === "SENT") return "SENT";
  if (raw === "DELIVERY_ACK" || raw === "DELIVERED") return "DELIVERED";
  if (raw === "READ" || raw === "PLAYED") return "READ";
  if (raw === "ERROR" || raw === "FAILED") return "FAILED";
  if (raw === "PENDING" || raw === "PENDING_ACK") return "PENDING";
  return fromMe ? "SENT" : "DELIVERED";
}

export function messageTimestamp(value: string | number | Date) {
  if (value instanceof Date) return value;
  if (typeof value === "number") return new Date(value < 10_000_000_000 ? value * 1000 : value);
  const asNumber = Number(value);
  if (Number.isFinite(asNumber) && String(value).trim() !== "" && !String(value).includes("T")) {
    return new Date(asNumber < 10_000_000_000 ? asNumber * 1000 : asNumber);
  }
  return new Date(value);
}

export function previewFor(mediaType: WhatsAppChatMediaType, body?: string | null, filename?: string | null) {
  const text = (body || "").trim();
  if (mediaType === "IMAGE") return text ? `📷 ${text}` : "📷 Photo";
  if (mediaType === "VIDEO") return text ? `🎥 ${text}` : "🎥 Video";
  if (mediaType === "AUDIO") return "🎤 Voice message";
  if (mediaType === "DOCUMENT") return `📄 ${filename || text || "Document"}`;
  if (mediaType === "STICKER") return "🎨 Sticker";
  if (mediaType === "LOCATION") return "📍 Location";
  if (mediaType === "CONTACT") return `👤 ${text || "Contact"}`;
  if (mediaType === "UNKNOWN") return text || "Message";
  return text || "";
}

/** Merge a batch of normalized messages by provider id (later records update body/ack). */
export function mergeByProviderId<T extends { providerMessageId: string }>(existing: T[], incoming: T[]) {
  const map = new Map<string, T>();
  for (const row of existing) map.set(row.providerMessageId, row);
  for (const row of incoming) {
    const previous = map.get(row.providerMessageId);
    map.set(row.providerMessageId, previous ? { ...previous, ...row } : row);
  }
  return [...map.values()];
}

export function isLidJid(jid: string) {
  return String(jid || "").endsWith("@lid");
}

/** "+91 98765 43210", "+971 50 123 4567", otherwise "+<digits>" in groups of three or four. */
export function formatPhone(digitsOrJid: string) {
  const digits = digitsOfJid(digitsOrJid).replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("91") && digits.length === 12) return `+91 ${digits.slice(2, 7)} ${digits.slice(7)}`;
  if (digits.startsWith("971") && digits.length === 12) return `+971 ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  if (digits.startsWith("1") && digits.length === 11) return `+1 ${digits.slice(1, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  if (digits.startsWith("44") && digits.length === 12) return `+44 ${digits.slice(2, 6)} ${digits.slice(6)}`;
  const cc = digits.length > 10 ? digits.slice(0, digits.length - 10) : "";
  const rest = cc ? digits.slice(cc.length) : digits;
  return `+${cc ? `${cc} ` : ""}${rest.replace(/(\d{3})(?=\d{4})/g, "$1 ")}`.trim();
}

/** A name worth showing: not empty and not just a phone number. */
export function realName(value?: string | null) {
  const text = (value || "").trim();
  return text && !/^[+\d\s().-]+$/.test(text) ? text : null;
}

/** One conversation per person: a LID chat with a known phone number joins that phone chat. */
export function conversationKey(chat: { jid: string; phoneJid?: string | null }) {
  return isLidJid(chat.jid) && chat.phoneJid ? chat.phoneJid : chat.jid;
}

/** Name order: saved contact or group subject, then the push name they use, then the formatted number. */
export function resolveChatName(input: { key: string; isGroup: boolean; names: (string | null | undefined)[]; pushName?: string | null }) {
  for (const name of input.names) { const real = realName(name); if (real) return real; }
  if (input.isGroup) return "Group";
  const push = realName(input.pushName);
  if (push) return push;
  if (isLidJid(input.key)) return "Unknown contact";
  return formatPhone(input.key) || input.key;
}

export function displayName(chat: { name?: string | null; jid: string; isGroup?: boolean }) {
  if (chat.name?.trim()) return chat.name.trim();
  if (chat.isGroup) return "Group";
  if (isLidJid(chat.jid)) return "Unknown contact";
  return formatPhone(chat.jid) || chat.jid;
}

