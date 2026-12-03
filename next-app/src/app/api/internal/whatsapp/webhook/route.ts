import { timingSafeEqual } from "node:crypto";

import { hashToken } from "@/lib/auth/crypto";
import { db } from "@/lib/db";
import { applyContactNames, asAck, clearChatData, updateChatAck, upsertChatMessages, upsertChatMeta } from "@/lib/services/whatsapp-chat";
import { storeStatusUpdate } from "@/lib/services/whatsapp-inbox";
import { z } from "zod";

/** Long text is cut instead of failing the whole batch. */
const text = (max: number) => z.string().transform((value) => value.slice(0, max));
const messageSchema = z.object({
  providerMessageId: z.string().min(1).max(200),
  chatJid: z.string().min(1).max(200),
  contactName: text(200).optional().nullable(),
  phoneJid: z.string().max(200).optional().nullable(),
  participant: z.string().max(200).optional().nullable(),
  isGroup: z.boolean().optional(),
  fromMe: z.boolean(),
  body: text(20_000).optional().nullable(),
  mediaType: z.string().max(40).optional().nullable(),
  mediaFilename: text(300).optional().nullable(),
  ack: z.string().max(40).optional().nullable(),
  timestamp: z.union([z.string(), z.number()]),
  pushName: text(200).optional().nullable(),
});
const chatSchema = z.object({
  jid: z.string().min(1).max(200),
  phoneJid: z.string().max(200).optional().nullable(),
  name: text(200).optional().nullable(),
  isGroup: z.boolean().optional(),
  unreadCount: z.number().int().min(0).max(100_000).optional().nullable(),
});
const contactSchema = z.object({
  jid: z.string().min(1).max(200),
  phoneJid: z.string().max(200).optional().nullable(),
  name: text(200),
});
/** Keep the valid rows of a batch; one odd message must not drop the other 99. */
function validRows<T>(schema: z.ZodType<T>, rows: unknown[] | undefined) {
  const kept: T[] = [];
  let dropped = 0;
  for (const row of rows || []) { const parsed = schema.safeParse(row); if (parsed.success) kept.push(parsed.data); else dropped += 1; }
  if (dropped) console.warn(`whatsapp webhook: dropped ${dropped} invalid row(s)`);
  return kept;
}
const payloadSchema = z.object({
  sessionKey: z.string().min(1).max(200),
  event: z.enum(["chat_messages", "chats", "contacts", "message_ack"]).optional(),
  source: z.string().max(40).optional(),
  messages: z.array(z.unknown()).max(1000).optional(),
  chats: z.array(z.unknown()).max(5000).optional(),
  contacts: z.array(z.unknown()).max(5000).optional(),
  status: z.enum(["DISCONNECTED", "INITIALIZING", "QR_READY", "CONNECTED", "FAILED"]).optional(),
  messageId: z.string().min(4).max(100).optional(),
  messageStatus: z.enum(["SERVER_ACK", "DELIVERY_ACK", "READ", "ERROR", "SENT", "DELIVERED", "FAILED", "PENDING"]).optional(),
  qrCode: z.string().max(16_000).optional(),
  phoneNumber: z.string().max(40).optional(),
  error: z.string().max(2_000).optional(),
});
export async function POST(request: Request) {
  const configured = process.env.WHATSAPP_BRIDGE_TOKEN;
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !provided || !timingSafeEqual(Buffer.from(hashToken(configured), "hex"), Buffer.from(hashToken(provided), "hex"))) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = payloadSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    console.warn("whatsapp webhook: invalid payload", parsed.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")}: ${issue.code}`).join("; "));
    return Response.json({ error: "Invalid payload" }, { status: 400 });
  }
  const body = { ...parsed.data, messages: validRows(messageSchema, parsed.data.messages), chats: validRows(chatSchema, parsed.data.chats), contacts: validRows(contactSchema, parsed.data.contacts) };
  const connection = body.sessionKey ? await db.whatsAppConnection.findUnique({ where: { sessionKey: body.sessionKey } }) : null;
  if (body.event === "chat_messages" && body.messages?.length && connection) {
    await upsertChatMessages(connection.id, body.messages, { countUnread: body.source !== "history" });
    return Response.json({ ok: true });
  }
  if (body.event === "chats" && body.chats?.length && connection) {
    await upsertChatMeta(connection.id, body.chats);
    return Response.json({ ok: true });
  }
  if (body.event === "contacts" && body.contacts.length && connection) {
    const renamed = await applyContactNames(connection.id, body.contacts);
    return Response.json({ ok: true, renamed });
  }
  if (body.event === "chat_messages" || body.event === "chats" || body.event === "contacts") return Response.json({ ok: true, ignored: true });
  if (body.messageId && body.messageStatus) {
    // Receipts from WhatsApp itself: SERVER_ACK = Sent, DELIVERY_ACK = Delivered, READ = Read.
    if (connection) await updateChatAck(connection.id, body.messageId, asAck(body.messageStatus, true));
    const mapped = body.messageStatus === "SERVER_ACK" || body.messageStatus === "SENT" || body.messageStatus === "PENDING" ? "SENT"
      : body.messageStatus === "DELIVERY_ACK" || body.messageStatus === "DELIVERED" ? "DELIVERED"
      : body.messageStatus === "READ" ? "READ"
      : body.messageStatus === "ERROR" || body.messageStatus === "FAILED" ? "FAILED"
      : null;
    if (mapped) {
      await storeStatusUpdate(db, { wamid: body.messageId, status: mapped, recipient: "", phoneNumberId: "", at: new Date(), errorDetail: body.error, raw: { messageStatus: body.messageStatus, error: body.error } });
    }
    const message = await db.whatsAppMessage.findFirst({ where: { providerMessageId: body.messageId } });
    if (!message) return Response.json({ ok: true, ignored: !connection && !mapped });
    const now = new Date();
    if (mapped === "DELIVERED" || mapped === "READ") {
      const next = message.status === "FAILED" && mapped === "DELIVERED" ? "FAILED" : "DELIVERED";
      await db.$transaction([
        db.whatsAppMessage.update({ where: { id: message.id }, data: { status: next, deliveredAt: message.deliveredAt ?? now } }),
        ...(message.deliveryId ? [db.reportDelivery.update({ where: { id: message.deliveryId }, data: { status: next, deliveredAt: message.deliveredAt ?? now } })] : []),
      ]);
    } else if (mapped === "FAILED" && message.status !== "DELIVERED") {
      const lastError = body.error || "WhatsApp reported that the message could not be delivered.";
      await db.$transaction([
        db.whatsAppMessage.update({ where: { id: message.id }, data: { status: "FAILED", lastError } }),
        ...(message.deliveryId ? [db.reportDelivery.update({ where: { id: message.deliveryId }, data: { status: "FAILED", lastError } })] : []),
      ]);
    }
    return Response.json({ ok: true });
  }
  if (!body.status) return Response.json({ error: "Invalid payload" }, { status: 400 });
  if (!connection) return Response.json({ error: "Session not found" }, { status: 404 });
  await db.whatsAppConnection.update({ where: { id: connection.id }, data: { status: body.status as "DISCONNECTED" | "INITIALIZING" | "QR_READY" | "CONNECTED" | "FAILED", qrCode: body.qrCode || (body.status === "QR_READY" ? connection.qrCode : null), qrExpiresAt: body.status === "QR_READY" ? new Date(Date.now() + 60_000) : null, phoneNumber: body.phoneNumber || connection.phoneNumber, lastConnectedAt: body.status === "CONNECTED" ? new Date() : connection.lastConnectedAt, lastError: body.error || null } });
  // The phone removed this linked device: forget its cached chats too, so the next link starts clean.
  if (body.status === "DISCONNECTED" && /logged this device out/i.test(body.error ?? "")) await clearChatData(connection.id);
  return Response.json({ ok: true });
}
