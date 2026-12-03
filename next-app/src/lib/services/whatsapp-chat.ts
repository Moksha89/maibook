import { randomUUID } from "node:crypto";
import "server-only";

import type { WhatsAppChatAck, WhatsAppChatDirection, WhatsAppChatMediaType } from "@prisma/client";

import { db } from "@/lib/db";
import { asAck, asMediaType, chatJidFromRecipient, conversationKey, formatPhone, isGroupJid, isLidJid, messageTimestamp, previewFor, realName, resolveChatName, type ChatMessageInput } from "./whatsapp-chat-map";

export * from "./whatsapp-chat-map";

/** countUnread is off for history imports: old messages synced at pairing are not new to the user. */
export async function upsertChatMessages(connectionId: string, records: ChatMessageInput[], options: { countUnread?: boolean } = {}) {
  const countUnread = options.countUnread ?? true;
  const valid = records.filter((row) => row.providerMessageId && row.chatJid);
  if (!valid.length) return { chats: 0, messages: 0 };
  let messages = 0;
  const touched = new Set<string>();
  for (const row of valid) {
    const fromMe = Boolean(row.fromMe);
    const direction: WhatsAppChatDirection = fromMe ? "OUT" : "IN";
    const mediaType = asMediaType(row.mediaType);
    const ack = asAck(row.ack, fromMe);
    const timestamp = messageTimestamp(row.timestamp);
    if (Number.isNaN(timestamp.getTime())) continue;
    const body = row.body ?? null;
    const preview = previewFor(mediaType, body, row.mediaFilename);
    const isGroup = row.isGroup ?? isGroupJid(row.chatJid);
    // In a group the push name is the sender, never the chat's name.
    const name = (row.contactName || (isGroup || fromMe ? "" : row.pushName) || "").trim() || null;
    const phoneJid = isLidJid(row.chatJid) && row.phoneJid ? row.phoneJid : null;
    const chat = await db.whatsAppChat.upsert({
      where: { connectionId_jid: { connectionId, jid: row.chatJid } },
      create: {
        id: randomUUID(),
        connectionId,
        jid: row.chatJid,
        name,
        phoneJid,
        isGroup,
        lastMessageAt: timestamp,
        lastPreview: preview,
        lastDirection: direction,
        lastAck: ack,
        unreadCount: 0,
      },
      update: {
        ...(name ? { name } : {}),
        ...(phoneJid ? { phoneJid } : {}),
        isGroup,
      },
    });
    touched.add(chat.id);
    const existing = await db.whatsAppChatMessage.findUnique({
      where: { connectionId_providerMessageId: { connectionId, providerMessageId: row.providerMessageId } },
    });
    if (existing) {
      await db.whatsAppChatMessage.update({
        where: { id: existing.id },
        data: {
          ...(body != null && body !== "" ? { body } : {}),
          ...(row.mediaFilename ? { mediaFilename: row.mediaFilename } : {}),
          mediaType,
          ack,
          ...(row.pushName && !fromMe ? { pushName: row.pushName } : {}),
        },
      });
    } else {
      await db.whatsAppChatMessage.create({
        data: {
          id: randomUUID(),
          connectionId,
          chatId: chat.id,
          providerMessageId: row.providerMessageId,
          fromMe,
          direction,
          body,
          mediaType,
          mediaFilename: row.mediaFilename || null,
          ack,
          timestamp,
          pushName: fromMe ? null : (row.pushName || (isGroup ? null : name)),
        },
      });
      if (!fromMe && countUnread) await db.whatsAppChat.update({ where: { id: chat.id }, data: { unreadCount: { increment: 1 } } });
    }
    messages += 1;
  }
  for (const chatId of touched) await refreshChatSummary(chatId);
  return { chats: touched.size, messages };
}

export async function refreshChatSummary(chatId: string) {
  const last = await db.whatsAppChatMessage.findFirst({ where: { chatId }, orderBy: [{ timestamp: "desc" }, { createdAt: "desc" }] });
  if (!last) return;
  // Unread is maintained on insert and cleared when the thread is opened in this UI. Never send a WhatsApp read receipt from here.
  await db.whatsAppChat.update({
    where: { id: chatId },
    data: {
      lastMessageAt: last.timestamp,
      lastPreview: previewFor(last.mediaType, last.body, last.mediaFilename),
      lastDirection: last.direction,
      lastAck: last.ack,
      ...(last.fromMe ? { unreadCount: 0 } : {}),
    },
  });
}


/** Clear the local unread badge only. Does not send a WhatsApp read receipt. */
export async function clearLocalUnread(connectionId: string, jid: string) {
  await db.whatsAppChat.updateMany({ where: { connectionId, jid }, data: { unreadCount: 0 } });
}

export async function updateChatAck(connectionId: string, providerMessageId: string, ack: WhatsAppChatAck) {
  const message = await db.whatsAppChatMessage.findUnique({ where: { connectionId_providerMessageId: { connectionId, providerMessageId } } });
  if (!message) return false;
  await db.whatsAppChatMessage.update({ where: { id: message.id }, data: { ack } });
  await refreshChatSummary(message.chatId);
  return true;
}

export async function upsertChatMeta(connectionId: string, chats: { jid: string; name?: string | null; phoneJid?: string | null; isGroup?: boolean; unreadCount?: number | null }[]) {
  const wanted = chats.filter((chat) => chat.jid);
  if (!wanted.length) return;
  // Only write what changed: the chat tab refreshes every few seconds.
  const existing = new Map((await db.whatsAppChat.findMany({ where: { connectionId, jid: { in: wanted.map((chat) => chat.jid) } }, select: { id: true, jid: true, name: true, phoneJid: true, isGroup: true, unreadCount: true } })).map((row) => [row.jid, row]));
  for (const chat of wanted) {
    const isGroup = chat.isGroup ?? isGroupJid(chat.jid);
    const name = chat.name?.trim() || null;
    const phoneJid = isLidJid(chat.jid) && chat.phoneJid ? chat.phoneJid : null;
    const row = existing.get(chat.jid);
    if (!row) {
      await db.whatsAppChat.create({ data: { id: randomUUID(), connectionId, jid: chat.jid, name, phoneJid, isGroup } }).catch(() => undefined);
      continue;
    }
    // A real name never gets replaced by a bare number.
    const nameUpdate = name && name !== row.name && (realName(name) || !realName(row.name)) ? { name } : {};
    const phoneUpdate = phoneJid && phoneJid !== row.phoneJid ? { phoneJid } : {};
    // WhatsApp's own unread count caps the local badge (never raises it, so a chat cleared here stays cleared).
    const unreadUpdate = typeof chat.unreadCount === "number" && chat.unreadCount >= 0 && chat.unreadCount < row.unreadCount ? { unreadCount: chat.unreadCount } : {};
    if (Object.keys(nameUpdate).length || Object.keys(phoneUpdate).length || Object.keys(unreadUpdate).length || row.isGroup !== isGroup) {
      await db.whatsAppChat.update({ where: { id: row.id }, data: { ...nameUpdate, ...phoneUpdate, ...unreadUpdate, isGroup } });
    }
  }
}

/**
 * Saved address-book names from the phone. Only renames chats that already exist (never creates rows),
 * skips groups, and only ever writes a real name, so a name is never replaced by a bare number.
 */
export async function applyContactNames(connectionId: string, contacts: { jid: string; phoneJid?: string | null; name: string }[]) {
  const byKey = new Map<string, string>();
  for (const contact of contacts) {
    const name = realName(contact.name);
    if (!name || !contact.jid || isGroupJid(contact.jid)) continue;
    byKey.set(contact.jid, name);
    if (contact.phoneJid && !byKey.has(contact.phoneJid)) byKey.set(contact.phoneJid, name);
  }
  if (!byKey.size) return 0;
  const keys = [...byKey.keys()];
  const rows = await db.whatsAppChat.findMany({ where: { connectionId, isGroup: false, OR: [{ jid: { in: keys } }, { phoneJid: { in: keys } }] }, select: { id: true, jid: true, phoneJid: true, name: true } });
  let renamed = 0;
  for (const row of rows) {
    const name = byKey.get(row.jid) || (row.phoneJid ? byKey.get(row.phoneJid) : undefined);
    if (!name || name === row.name) continue;
    await db.whatsAppChat.update({ where: { id: row.id }, data: { name } });
    renamed += 1;
  }
  return renamed;
}

/** Fill in phone numbers for LID chats from the session's stored LID↔phone mappings (read-only bridge call). */
const lidCheckedAt = new Map<string, number>();
export async function resolveLidChats(connection: { id: string; sessionKey: string; status: string }, force = false) {
  if (connection.status !== "CONNECTED") return 0;
  const last = lidCheckedAt.get(connection.id) || 0;
  if (!force && Date.now() - last < 10 * 60_000) return 0;
  lidCheckedAt.set(connection.id, Date.now());
  const rows = await db.whatsAppChat.findMany({ where: { connectionId: connection.id, jid: { endsWith: "@lid" }, phoneJid: null }, select: { jid: true } });
  if (!rows.length) return 0;
  const { lookupWhatsAppLids } = await import("./whatsapp-bridge");
  const { mappings } = await lookupWhatsAppLids(connection.sessionKey, rows.map((row) => row.jid));
  let updated = 0;
  for (const [lid, pn] of Object.entries(mappings || {})) {
    if (!/^\d+@s\.whatsapp\.net$/.test(pn)) continue;
    updated += (await db.whatsAppChat.updateMany({ where: { connectionId: connection.id, jid: lid, phoneJid: null }, data: { phoneJid: pn } })).count;
  }
  return updated;
}

export type ConversationItem = {
  key: string;
  jids: string[];
  name: string;
  phone: string | null;
  isGroup: boolean;
  lastMessageAt: Date | null;
  lastPreview: string | null;
  lastDirection: "IN" | "OUT" | null;
  lastAck: WhatsAppChatAck | null;
  unreadCount: number;
};

/** WhatsApp Web style list: one row per person or group with messages, newest first, with the best known name. */
export async function listConversations(connectionId: string): Promise<ConversationItem[]> {
  const chats = await db.whatsAppChat.findMany({ where: { connectionId }, select: { id: true, jid: true, name: true, phoneJid: true, isGroup: true, lastMessageAt: true, lastPreview: true, lastDirection: true, lastAck: true, unreadCount: true } });
  const byJid = new Map(chats.map((chat) => [chat.jid, chat]));
  const pushRows = await db.$queryRaw<{ chat_id: string; push_name: string }[]>`
    select distinct on (chat_id) chat_id::text, push_name from whatsapp_chat_messages
    where connection_id = ${connectionId}::uuid and not from_me and push_name is not null and push_name <> ''
    order by chat_id, timestamp desc`;
  const pushByChat = new Map(pushRows.map((row) => [row.chat_id, row.push_name]));
  const groups = new Map<string, typeof chats>();
  for (const chat of chats) {
    const key = conversationKey(chat);
    groups.set(key, [...(groups.get(key) || []), chat]);
  }
  const items: ConversationItem[] = [];
  for (const [key, members] of groups) {
    const withMessages = members.filter((chat) => chat.lastMessageAt);
    if (!withMessages.length) continue;
    const latest = withMessages.reduce((a, b) => ((b.lastMessageAt?.getTime() || 0) > (a.lastMessageAt?.getTime() || 0) ? b : a));
    const isGroup = members.some((chat) => chat.isGroup);
    const keyChat = byJid.get(key);
    const pushName = isGroup ? null : members.map((chat) => pushByChat.get(chat.id)).find(Boolean) || null;
    const name = resolveChatName({ key, isGroup, names: [keyChat?.name, ...members.map((chat) => chat.name)], pushName });
    items.push({
      key,
      jids: members.map((chat) => chat.jid),
      name,
      phone: isGroup || isLidJid(key) ? null : formatPhone(key),
      isGroup,
      lastMessageAt: latest.lastMessageAt,
      lastPreview: latest.lastPreview,
      lastDirection: latest.lastDirection,
      lastAck: latest.lastAck,
      unreadCount: members.reduce((sum, chat) => sum + chat.unreadCount, 0),
    });
  }
  return items.sort((a, b) => (b.lastMessageAt?.getTime() || 0) - (a.lastMessageAt?.getTime() || 0));
}

export type ConversationMessage = {
  id: string;
  providerMessageId: string;
  fromMe: boolean;
  body: string | null;
  mediaType: WhatsAppChatMediaType;
  mediaFilename: string | null;
  ack: WhatsAppChatAck;
  timestamp: Date;
  sender: string | null;
};

/** Newest page of a conversation (or the page before a cursor), returned oldest first. */
export async function conversationMessages(connectionId: string, jids: string[], options: { before?: Date; limit?: number } = {}): Promise<{ messages: ConversationMessage[]; more: boolean }> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 60));
  const rows = await db.whatsAppChatMessage.findMany({
    where: { connectionId, chat: { jid: { in: jids } }, ...(options.before ? { timestamp: { lt: options.before } } : {}) },
    orderBy: [{ timestamp: "desc" }, { createdAt: "desc" }],
    take: limit + 1,
    select: { id: true, providerMessageId: true, fromMe: true, body: true, mediaType: true, mediaFilename: true, ack: true, timestamp: true, pushName: true },
  });
  const more = rows.length > limit;
  return {
    more,
    messages: rows.slice(0, limit).reverse().map(({ pushName, ...row }) => ({ ...row, sender: row.fromMe ? null : realName(pushName) })),
  };
}

/** Members of one conversation, by its list key. */
export async function conversationJids(connectionId: string, key: string) {
  const rows = await db.whatsAppChat.findMany({ where: { connectionId, OR: [{ jid: key }, { phoneJid: key }] }, select: { jid: true } });
  return rows.length ? rows.map((row) => row.jid) : [key];
}

/** Seed chats from older outbound delivery rows that predate the chat tables. Idempotent by provider message id. */
export async function seedChatsFromDeliveries(connectionId: string) {
  const rows = await db.whatsAppMessage.findMany({
    where: { connectionId, providerMessageId: { not: null } },
    select: { providerMessageId: true, recipient: true, mode: true, status: true, sentAt: true, createdAt: true, deliveryId: true },
  });
  if (!rows.length) return { chats: 0, messages: 0 };
  const deliveries = rows.some((row) => row.deliveryId)
    ? await db.reportDelivery.findMany({
        where: { id: { in: rows.map((row) => row.deliveryId).filter((id): id is string => Boolean(id)) } },
        include: { report: { select: { type: true, format: true, company: { select: { name: true } } } } },
      })
    : [];
  const byDelivery = new Map(deliveries.map((row) => [row.id, row]));
  const records: ChatMessageInput[] = [];
  for (const row of rows) {
    const jid = chatJidFromRecipient(row.recipient);
    if (!jid || !row.providerMessageId) continue;
    const delivery = row.deliveryId ? byDelivery.get(row.deliveryId) : undefined;
    const report = delivery?.report;
    const label = report ? `${report.company?.name || "Company"} · ${report.type.replaceAll("_", " ")} · ${report.format}` : row.mode.replaceAll("_", " ");
    records.push({
      providerMessageId: row.providerMessageId,
      chatJid: jid,
      fromMe: true,
      body: label,
      mediaType: row.mode === "PDF" ? "DOCUMENT" : row.mode === "IMAGE" || row.mode === "BOTH" ? "IMAGE" : "TEXT",
      ack: row.status === "DELIVERED" ? "DELIVERED" : row.status === "FAILED" ? "FAILED" : row.status === "SENT" ? "SENT" : "PENDING",
      timestamp: row.sentAt ?? row.createdAt,
    });
  }
  return upsertChatMessages(connectionId, records);
}

export type BridgeChatMessage = ChatMessageInput;
export type BridgeChat = { jid: string; name?: string | null; isGroup?: boolean; messages?: BridgeChatMessage[] };

export async function importBridgeSnapshot(connectionId: string, snapshot: { chats?: BridgeChat[]; messages?: BridgeChatMessage[] }) {
  if (snapshot.chats?.length) await upsertChatMeta(connectionId, snapshot.chats);
  const records = [
    ...(snapshot.messages || []),
    ...(snapshot.chats || []).flatMap((chat) => (chat.messages || []).map((message) => ({ ...message, chatJid: message.chatJid || chat.jid, contactName: message.contactName || chat.name }))),
  ];
  return upsertChatMessages(connectionId, records, { countUnread: false });
}

export type OutboundRecordInput = {
  connectionId: string;
  recipient: string;
  providerMessageId: string;
  body?: string | null;
  mediaType?: WhatsAppChatMediaType;
  mediaFilename?: string | null;
  ack?: WhatsAppChatAck;
  timestamp?: Date;
};

export async function recordOutboundChatMessage(input: OutboundRecordInput) {
  const jid = chatJidFromRecipient(input.recipient);
  if (!jid) return;
  await upsertChatMessages(input.connectionId, [{
    providerMessageId: input.providerMessageId,
    chatJid: jid,
    fromMe: true,
    body: input.body || null,
    mediaType: input.mediaType || "TEXT",
    mediaFilename: input.mediaFilename || null,
    ack: input.ack || "SENT",
    timestamp: input.timestamp || new Date(),
  }]);
}


/** Logout: remove this connection's cached chats and messages so the next link starts clean. Delivery history is kept. */
export async function clearChatData(connectionId: string) {
  await db.$transaction([
    db.whatsAppChatMessage.deleteMany({ where: { connectionId } }),
    db.whatsAppChat.deleteMany({ where: { connectionId } }),
    db.whatsAppConnection.update({ where: { id: connectionId }, data: { lastHistorySyncAt: null } }),
  ]);
}

/** Pull the live bridge snapshot into the database, and occasionally request older history. Never sends a WhatsApp message or touches the session pairing. */
export async function refreshChatsFromBridge(connection: { id: string; sessionKey: string; status: string; lastHistorySyncAt: Date | null }) {
  const { listWhatsAppChats, syncWhatsAppHistory } = await import("./whatsapp-bridge");
  try {
    const listed = await listWhatsAppChats(connection.sessionKey);
    if (listed.chats?.length) await upsertChatMeta(connection.id, listed.chats);
    if (listed.messages?.length) await importBridgeSnapshot(connection.id, { messages: listed.messages as ChatMessageInput[] });
  } catch {
    /* The previous bridge build may not have the chat routes yet. */
  }
  await resolveLidChats(connection).catch(() => undefined);
  const stale = !connection.lastHistorySyncAt || Date.now() - connection.lastHistorySyncAt.getTime() > 30 * 60_000;
  if (connection.status !== "CONNECTED" || !stale) return;
  // Backfill older history in the background so opening the Web WhatsApp tab is not held up by the 20s sync.
  void (async () => {
    try {
      const oldestByChat = await db.whatsAppChat.findMany({
        where: { connectionId: connection.id, messages: { some: {} } },
        take: 40,
        orderBy: { lastMessageAt: "desc" },
        include: { messages: { orderBy: { timestamp: "asc" }, take: 1 } },
      });
      const anchors = oldestByChat.flatMap((chat) => {
        const oldest = chat.messages[0];
        return oldest ? [{ jid: chat.jid, oldestMessageId: oldest.providerMessageId, oldestFromMe: oldest.fromMe, oldestTimestamp: oldest.timestamp.getTime() }] : [];
      });
      const synced = await syncWhatsAppHistory(connection.sessionKey, { anchors, limitPerChat: 50 });
      if (synced.chats?.length) await upsertChatMeta(connection.id, synced.chats);
      if (synced.messages?.length) await importBridgeSnapshot(connection.id, { messages: synced.messages as ChatMessageInput[] });
    } catch {
      /* History request is best-effort; Load earlier can retry a single chat. */
    }
    await db.whatsAppConnection.update({ where: { id: connection.id }, data: { lastHistorySyncAt: new Date() } }).catch(() => undefined);
  })();
}

export async function requestEarlierMessages(connection: { id: string; sessionKey: string }, jid: string) {
  const { syncWhatsAppHistory, listWhatsAppChatMessages } = await import("./whatsapp-bridge");
  const oldest = await db.whatsAppChatMessage.findFirst({ where: { connectionId: connection.id, chat: { jid } }, orderBy: { timestamp: "asc" } });
  await syncWhatsAppHistory(connection.sessionKey, {
    jid,
    limitPerChat: 50,
    force: true,
    oldestMessageId: oldest?.providerMessageId,
    oldestFromMe: oldest?.fromMe,
    oldestTimestamp: oldest?.timestamp.getTime(),
  });
  await new Promise((resolve) => setTimeout(resolve, 2500));
  try {
    const listed = await listWhatsAppChatMessages(connection.sessionKey, jid, { limit: 500 });
    await importBridgeSnapshot(connection.id, { messages: (listed.messages || []) as ChatMessageInput[] });
  } catch {
    /* The webhook will persist history events as they arrive. */
  }
}
