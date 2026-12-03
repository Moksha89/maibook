import type { Prisma, PrismaClient } from "@prisma/client";

import { classifyThrown, retryDelayMs, WhatsAppError } from "@/lib/whatsapp/errors";
import { toE164 } from "@/lib/whatsapp/phone";
import { TokenBucket } from "@/lib/whatsapp/rate-limit";
import { templateMessage } from "@/lib/whatsapp/templates";
import type { OutboundContent, WhatsAppProvider } from "@/lib/whatsapp/types";
import { requiresTemplate } from "@/lib/whatsapp/window";
import { applyStoredStatuses } from "./whatsapp-inbox";
import { persistOutboundMedia } from "./whatsapp-delivery-file";

/**
 * Outbound queue. enqueueMessage writes a wa_messages row (QUEUED) and its wa_outbox row in one transaction;
 * drainOutbox (worker) claims due rows with SKIP LOCKED, applies the 24h window rule and the rate limit,
 * sends through the provider and retries 429/5xx with backoff. Permanent errors are dead-lettered at once.
 */

export interface StoredPayload { content: OutboundContent; fallbackTemplate?: { name: string; params: string[] }; storedFile?: { filePath: string; filename: string; mime: string } }

const KIND = { text: "TEXT", template: "TEMPLATE", image: "IMAGE", document: "DOCUMENT" } as const;
const json = (value: unknown) => value as Prisma.InputJsonValue;

export async function enqueueMessage(db: PrismaClient, input: { to: string; content: OutboundContent; fallbackTemplate?: StoredPayload["fallbackTemplate"]; provider?: "CLOUD" | "BAILEYS"; idempotencyKey?: string; createdById?: string; defaultCountryCode?: string; maxAttempts?: number }) {
  const e164 = toE164(input.to, input.defaultCountryCode);
  if (input.fallbackTemplate) templateMessage(input.fallbackTemplate.name, input.fallbackTemplate.params, input.content.kind === "document" ? { ...input.content.media, filename: input.content.filename } : undefined);
  if (input.content.kind === "template") templateMessage(input.content.name, input.content.bodyParams, input.content.headerDocument);
  if (input.idempotencyKey) {
    const existing = await db.waMessage.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: { outbox: true } });
    if (existing) return { message: existing, duplicate: true };
  }
  const waId = e164.slice(1);
  const message = await db.$transaction(async (tx) => {
    const contact = await tx.waContact.upsert({ where: { waId }, update: {}, create: { waId, e164 } });
    const payload: StoredPayload = { content: input.content, ...(input.fallbackTemplate ? { fallbackTemplate: input.fallbackTemplate } : {}) };
    return tx.waMessage.create({ data: {
      contactId: contact.id, provider: input.provider ?? "CLOUD", direction: "OUTBOUND", kind: KIND[input.content.kind], status: "QUEUED",
      templateName: input.content.kind === "template" ? input.content.name : null,
      body: input.content.kind === "text" ? input.content.body : input.content.kind === "template" ? input.content.bodyParams?.join(" | ") || input.content.name : input.content.caption ?? null,
      payload: json(payload), idempotencyKey: input.idempotencyKey ?? null, createdById: input.createdById ?? null,
      outbox: { create: { maxAttempts: input.maxAttempts ?? 6 } },
    }, include: { outbox: true } });
  });
  return { message, duplicate: false };
}

/** Media bytes are only needed until the send succeeds; keep the DB row small afterwards. */
function stripBytes(payload: StoredPayload, mediaId?: string): StoredPayload {
  const strip = <T extends object>(media: T): T => ("base64" in media ? ({ mediaId: mediaId ?? "uploaded" } as unknown as T) : media);
  const content = payload.content;
  if (content.kind === "image" || content.kind === "document") return { ...payload, content: { ...content, media: strip(content.media) } };
  if (content.kind === "template" && content.headerDocument) return { ...payload, content: { ...content, headerDocument: { ...strip(content.headerDocument), ...(content.headerDocument.filename ? { filename: content.headerDocument.filename } : {}) } } };
  return payload;
}

/** Decide what to actually send: the message itself, its template fallback, or nothing (window closed). */
export function resolveContent(payload: StoredPayload, lastInboundAt: Date | null, enforcesWindow: boolean, now = new Date()): OutboundContent {
  if (!enforcesWindow || !requiresTemplate(payload.content.kind, lastInboundAt, now)) return payload.content;
  if (!payload.fallbackTemplate) throw new WhatsAppError("Outside the 24-hour window: only an approved template can be sent.", "window");
  const content = payload.content;
  const header = content.kind === "document" ? { ...content.media, filename: content.filename } : undefined;
  return templateMessage(payload.fallbackTemplate.name, payload.fallbackTemplate.params, header);
}

export interface DrainOptions { workerId: string; providers: Partial<Record<"CLOUD" | "BAILEYS", WhatsAppProvider>>; bucket: TokenBucket; limit?: number; now?: () => Date; random?: () => number }

/** Worker: send due outbox rows. Returns counts for logging. */
export async function drainOutbox(db: PrismaClient, options: DrainOptions) {
  const now = options.now ?? (() => new Date());
  const counts = { sent: 0, retried: 0, dead: 0, throttled: 0 };
  for (let index = 0; index < (options.limit ?? 50); index += 1) {
    if (!options.bucket.tryTake()) { counts.throttled += 1; break; }
    const rows = await db.$queryRaw<{ id: string }[]>`
      UPDATE wa_outbox SET status = 'PROCESSING', attempts = attempts + 1, locked_at = NOW(), locked_by = ${options.workerId}, updated_at = NOW()
      WHERE id = (SELECT id FROM wa_outbox
        WHERE (status = 'PENDING' AND run_after <= ${now()}) OR (status = 'PROCESSING' AND locked_at < NOW() - INTERVAL '15 minutes')
        ORDER BY run_after, id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id`;
    if (!rows[0]) break;
    const outbox = await db.waOutbox.findUniqueOrThrow({ where: { id: rows[0].id }, include: { message: { include: { contact: true } } } });
    const { message } = outbox;
    const provider = options.providers[message.provider];
    await db.waMessage.update({ where: { id: message.id }, data: { status: "SENDING" } });
    try {
      if (!provider) throw new WhatsAppError(`Provider ${message.provider} is not available in this worker.`, "config");
      const payload = message.payload as unknown as StoredPayload;
      const content = resolveContent(payload, message.contact.lastInboundAt, provider.enforcesServiceWindow, now());
      const result = await provider.send(message.contact.e164, content);
      const sentAt = now();
      const storedFile = await persistOutboundMedia(message.id, content).catch(() => undefined);
      await db.$transaction(async (tx) => {
        await tx.waMessage.update({ where: { id: message.id }, data: {
          status: "SENT", wamid: result.providerMessageId, sentAt, errorCode: null, errorKind: null, errorMessage: null,
          payload: json({ ...stripBytes(payload, result.mediaId), ...(storedFile ? { storedFile } : {}) }),
          ...(content.kind === "template" && message.kind !== "TEMPLATE" ? { templateName: content.name } : {}),
        } });
        await tx.waOutbox.update({ where: { id: outbox.id }, data: { status: "DONE", lockedAt: null, lockedBy: null, lastError: null } });
        await applyStoredStatuses(tx, message.id, result.providerMessageId);
      });
      counts.sent += 1;
    } catch (thrown) {
      const error = thrown instanceof WhatsAppError ? thrown : classifyThrown(thrown);
      const final = !error.retryable || outbox.attempts >= outbox.maxAttempts;
      const lastError = `${error.kind}: ${error.message}`.slice(0, 1000);
      await db.$transaction([
        db.waOutbox.update({ where: { id: outbox.id }, data: final
          ? { status: "DEAD", lockedAt: null, lockedBy: null, lastError }
          : { status: "PENDING", lockedAt: null, lockedBy: null, lastError, runAfter: new Date(now().getTime() + retryDelayMs(outbox.attempts, error, options.random)) } }),
        db.waMessage.update({ where: { id: message.id }, data: { status: final ? "FAILED" : "QUEUED", failedAt: final ? now() : null, errorCode: error.details.code ?? null, errorKind: error.kind, errorMessage: error.message.slice(0, 1000) } }),
      ]);
      if (final) counts.dead += 1; else counts.retried += 1;
      // Back off the whole drain on a rate limit so the next rows do not hit it too.
      if (error.kind === "rate_limit") break;
    }
  }
  return counts;
}

/**
 * Send one message now through a provider and record it like an outbox send (wa_messages + wa_outbox), for
 * user-initiated sends that want an immediate result in the UI. The outbox row is claimed (PROCESSING) before
 * the send, so the worker never picks it up, and is closed DONE or DEAD. Media bytes are never stored.
 */
export async function sendMessageNow(db: PrismaClient, provider: WhatsAppProvider, input: { to: string; content: OutboundContent; idempotencyKey?: string; createdById?: string; defaultCountryCode?: string }) {
  const e164 = toE164(input.to, input.defaultCountryCode);
  if (input.idempotencyKey) {
    const existing = await db.waMessage.findUnique({ where: { idempotencyKey: input.idempotencyKey } });
    if (existing) return { message: existing, duplicate: true, error: existing.status === "FAILED" ? existing.errorMessage ?? "Failed." : null };
  }
  const waId = e164.slice(1);
  const stored: StoredPayload = stripBytes({ content: input.content });
  const providerEnum = provider.id === "cloud" ? "CLOUD" : "BAILEYS";
  const message = await db.$transaction(async (tx) => {
    const contact = await tx.waContact.upsert({ where: { waId }, update: {}, create: { waId, e164 } });
    return tx.waMessage.create({ data: {
      contactId: contact.id, provider: providerEnum, direction: "OUTBOUND", kind: KIND[input.content.kind], status: "SENDING",
      body: input.content.kind === "text" ? input.content.body : input.content.kind === "template" ? input.content.bodyParams?.join(" | ") || input.content.name : input.content.caption ?? null,
      templateName: input.content.kind === "template" ? input.content.name : null,
      payload: json(stored), idempotencyKey: input.idempotencyKey ?? null, createdById: input.createdById ?? null,
      outbox: { create: { status: "PROCESSING", attempts: 1, maxAttempts: 1, lockedAt: new Date(), lockedBy: "inline" } },
    }, include: { outbox: true } });
  });
  let result: Awaited<ReturnType<WhatsAppProvider["send"]>>;
  try { result = await provider.send(e164, input.content); }
  catch (thrown) {
    const error = thrown instanceof WhatsAppError ? thrown : classifyThrown(thrown);
    const text = error.message.slice(0, 1000);
    const [, updated] = await db.$transaction([
      db.waOutbox.update({ where: { messageId: message.id }, data: { status: "DEAD", lockedAt: null, lockedBy: null, lastError: `${error.kind}: ${text}` } }),
      db.waMessage.update({ where: { id: message.id }, data: { status: "FAILED", failedAt: new Date(), errorCode: error.details.code ?? null, errorKind: error.kind, errorMessage: text } }),
    ]);
    return { message: updated, duplicate: false, error: text };
  }
  // The message is out: a bookkeeping failure here must not be reported as a failed send.
  try {
    const storedFile = await persistOutboundMedia(message.id, input.content).catch(() => undefined);
    const updated = await db.$transaction(async (tx) => {
      const row = await tx.waMessage.update({ where: { id: message.id }, data: { status: "SENT", wamid: result.providerMessageId, sentAt: new Date(), ...(storedFile ? { payload: json({ ...stored, storedFile }) } : {}) } });
      await tx.waOutbox.update({ where: { messageId: message.id }, data: { status: "DONE", lockedAt: null, lockedBy: null } });
      await applyStoredStatuses(tx, message.id, result.providerMessageId);
      return row;
    });
    return { message: updated, duplicate: false, error: null };
  } catch (thrown) {
    console.error("WhatsApp send recorded late:", thrown instanceof Error ? thrown.message.split("\n").pop() : thrown);
    await db.waOutbox.update({ where: { messageId: message.id }, data: { status: "DONE", lockedAt: null, lockedBy: null } }).catch(() => undefined);
    const updated = await db.waMessage.update({ where: { id: message.id }, data: { status: "SENT", sentAt: new Date() } }).catch(() => message);
    return { message: updated, duplicate: false, error: null };
  }
}
