import type { Prisma, PrismaClient } from "@prisma/client";

import { bodyDigest } from "@/lib/whatsapp/webhook/signature";
import { nextStatus, parseWebhook, WebhookPayloadError, type InboundMessage, type StatusUpdate } from "@/lib/whatsapp/webhook/parse";

/**
 * Webhook storage and processing for the WhatsApp Cloud API.
 * The route only verifies the signature and calls recordWebhookEvent (one insert, deduped), then answers 200.
 * The worker calls processWebhookEvents to turn stored events into contacts, messages and statuses.
 * Takes the Prisma client as an argument so it runs the same against a scratch database in tests.
 */
type Db = PrismaClient | Prisma.TransactionClient;

export async function recordWebhookEvent(db: PrismaClient, rawBody: string) {
  const dedupeKey = bodyDigest(rawBody);
  const result = await db.waWebhookEvent.createMany({ data: [{ dedupeKey, rawBody }], skipDuplicates: true });
  return { dedupeKey, duplicate: result.count === 0 };
}

const json = (value: unknown) => value as Prisma.InputJsonValue;

async function upsertContact(db: Db, waId: string, profileName?: string, inboundAt?: Date) {
  const existing = await db.waContact.findUnique({ where: { waId } });
  if (!existing) return db.waContact.create({ data: { waId, e164: `+${waId}`, profileName: profileName ?? null, lastInboundAt: inboundAt ?? null } });
  const later = inboundAt && (!existing.lastInboundAt || inboundAt > existing.lastInboundAt);
  if (!later && !(profileName && profileName !== existing.profileName)) return existing;
  return db.waContact.update({ where: { id: existing.id }, data: { ...(later ? { lastInboundAt: inboundAt } : {}), ...(profileName ? { profileName } : {}) } });
}

export async function storeInboundMessage(db: Db, message: InboundMessage) {
  const contact = await upsertContact(db, message.from, message.profileName, message.at);
  // Idempotent on wamid: Meta may deliver the same message in several webhook calls.
  const created = await db.waMessage.createMany({ data: [{ contactId: contact.id, provider: "CLOUD", direction: "INBOUND", kind: message.kind, status: "RECEIVED", wamid: message.wamid, body: message.body, payload: json(message.raw), receivedAt: message.at }], skipDuplicates: true });
  return created.count === 1;
}

const STATUS_TIME: Record<StatusUpdate["status"], "sentAt" | "deliveredAt" | "readAt" | "failedAt"> = { SENT: "sentAt", DELIVERED: "deliveredAt", READ: "readAt", FAILED: "failedAt" };

/** Moves a message's status forward (never backward) and stamps the time. */
export async function applyStatus(db: Db, messageId: string, update: Pick<StatusUpdate, "status" | "at" | "errorCode" | "errorTitle" | "errorDetail">) {
  const message = await db.waMessage.findUnique({ where: { id: messageId } });
  if (!message) return;
  const status = nextStatus(message.status, update.status) as Prisma.WaMessageUpdateInput["status"];
  const field = STATUS_TIME[update.status];
  await db.waMessage.update({ where: { id: messageId }, data: {
    status,
    ...(message[field] ? {} : { [field]: update.at }),
    ...(update.status === "FAILED" && status === "FAILED" ? { errorCode: update.errorCode ?? null, errorKind: "permanent", errorMessage: [update.errorTitle, update.errorDetail].filter(Boolean).join(": ").slice(0, 1000) || "WhatsApp reported the message failed." } : {}),
  } });
}

export async function storeStatusUpdate(db: Db, update: StatusUpdate, eventId?: string) {
  const message = await db.waMessage.findUnique({ where: { wamid: update.wamid }, select: { id: true } });
  const inserted = await db.waStatusEvent.createMany({ data: [{ wamid: update.wamid, status: update.status, messageId: message?.id ?? null, eventId: eventId ?? null, occurredAt: update.at, errorCode: update.errorCode ?? null, errorMessage: [update.errorTitle, update.errorDetail].filter(Boolean).join(": ").slice(0, 1000) || null, payload: json(update.raw) }], skipDuplicates: true });
  if (inserted.count && message) await applyStatus(db, message.id, update);
  return inserted.count === 1;
}

/** A status can arrive before the send result is written. Once the wamid is known, replay those statuses. */
export async function applyStoredStatuses(db: Db, messageId: string, wamid: string) {
  const events = await db.waStatusEvent.findMany({ where: { wamid, messageId: null }, orderBy: { occurredAt: "asc" } });
  for (const event of events) {
    await db.waStatusEvent.update({ where: { id: event.id }, data: { messageId } });
    await applyStatus(db, messageId, { status: event.status as StatusUpdate["status"], at: event.occurredAt, errorCode: event.errorCode ?? undefined, errorDetail: event.errorMessage ?? undefined });
  }
}

/** Worker: process stored webhook events (oldest first). Safe to run in several workers thanks to SKIP LOCKED. */
export async function processWebhookEvents(db: PrismaClient, options: { limit?: number; phoneNumberId?: string; maxAttempts?: number } = {}) {
  const limit = options.limit ?? 50;
  const maxAttempts = options.maxAttempts ?? 5;
  let processed = 0;
  for (let index = 0; index < limit; index += 1) {
    const rows = await db.$queryRaw<{ id: string; raw_body: string }[]>`
      UPDATE wa_webhook_events SET status = 'PROCESSING', attempts = attempts + 1, locked_at = NOW()
      WHERE id = (SELECT id FROM wa_webhook_events
        WHERE (status IN ('PENDING', 'FAILED') AND attempts < ${maxAttempts}) OR (status = 'PROCESSING' AND locked_at < NOW() - INTERVAL '10 minutes')
        ORDER BY received_at, id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id, raw_body`;
    const event = rows[0];
    if (!event) break;
    try {
      const parsed = parseWebhook(JSON.parse(event.raw_body));
      await db.$transaction(async (tx) => {
        for (const message of parsed.messages) if (!options.phoneNumberId || message.phoneNumberId === options.phoneNumberId) await storeInboundMessage(tx, message);
        for (const status of parsed.statuses) if (!options.phoneNumberId || status.phoneNumberId === options.phoneNumberId) await storeStatusUpdate(tx, status, event.id);
        await tx.waWebhookEvent.update({ where: { id: event.id }, data: { status: "PROCESSED", processedAt: new Date(), lockedAt: null, lastError: null } });
      });
    } catch (error) {
      const rejected = error instanceof WebhookPayloadError || error instanceof SyntaxError;
      await db.waWebhookEvent.update({ where: { id: event.id }, data: { status: rejected ? "REJECTED" : "FAILED", lockedAt: null, lastError: (error instanceof Error ? error.message : String(error)).slice(0, 1000) } });
    }
    processed += 1;
  }
  return processed;
}
