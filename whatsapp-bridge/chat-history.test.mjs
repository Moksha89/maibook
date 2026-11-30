import assert from "node:assert/strict";
import test from "node:test";
import { extractContent, isGroupJid, normalizedFromWaMessage, shouldSkipMessage, storeFor } from "./chat-history.mjs";

test("extracts text, captions and media types", () => {
  assert.equal(extractContent({ message: { conversation: "Hello" } }).type, "TEXT");
  assert.equal(extractContent({ message: { imageMessage: { caption: "Site" } } }).type, "IMAGE");
  assert.equal(extractContent({ message: { imageMessage: { caption: "Site" } } }).text, "Site");
  assert.equal(extractContent({ message: { documentMessage: { fileName: "a.pdf", caption: "Ledger" } } }).filename, "a.pdf");
  assert.equal(extractContent({ message: { audioMessage: { ptt: true } } }).type, "AUDIO");
});

test("skips protocol and reaction messages", () => {
  assert.equal(shouldSkipMessage({ message: { protocolMessage: { type: 0 } } }), true);
  assert.equal(shouldSkipMessage({ message: { reactionMessage: { text: "👍" } } }), true);
  assert.equal(shouldSkipMessage({ message: { conversation: "Hi" } }), false);
});

test("normalizes inbound and outbound messages idempotently by id", () => {
  const store = storeFor("test-session");
  const inbound = normalizedFromWaMessage(store, {
    key: { id: "ABC", remoteJid: "971501234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "Hi" },
    messageTimestamp: 1732723200,
    pushName: "Amit",
  });
  assert.equal(inbound.fromMe, false);
  assert.equal(inbound.direction, "IN");
  assert.equal(inbound.body, "Hi");
  assert.equal(inbound.contactName, "Amit");
  assert.equal(inbound.timestamp, 1732723200000);
  assert.equal(isGroupJid(inbound.chatJid), false);
  const again = normalizedFromWaMessage(store, {
    key: { id: "ABC", remoteJid: "971501234567@s.whatsapp.net", fromMe: false },
    message: { conversation: "Hi" },
    messageTimestamp: 1732723200,
    pushName: "Amit",
  });
  assert.equal(again.providerMessageId, inbound.providerMessageId);
});

test("maps LID chats to phone numbers and names them from the phone contact", async () => {
  const { rememberContact, rememberLidMapping, phoneJidFor, chatName, listChats } = await import("./chat-history.mjs");
  const store = storeFor("lid-session");
  rememberContact(store, { id: "971500000001@s.whatsapp.net", name: "Ravi Office" });
  rememberLidMapping(store, "123456789:3@lid", "971500000001:3@s.whatsapp.net");
  assert.equal(phoneJidFor(store, "123456789@lid"), "971500000001@s.whatsapp.net");
  assert.equal(chatName(store, "123456789@lid", null), "Ravi Office");
  rememberContact(store, { id: "555@lid", phoneNumber: "971500000002@s.whatsapp.net", notify: "Asha" });
  assert.equal(phoneJidFor(store, "555@lid"), "971500000002@s.whatsapp.net");
  assert.equal(chatName(store, "971500000002@s.whatsapp.net", null), "Asha");
  const message = normalizedFromWaMessage(store, { key: { id: "M1", remoteJid: "555@lid", fromMe: false }, message: { conversation: "hi" }, messageTimestamp: 1700000000 });
  assert.equal(message.phoneJid, "971500000002@s.whatsapp.net");
  assert.ok(Array.isArray(listChats("lid-session")));
});

test("reads more message kinds instead of leaving them blank", () => {
  assert.equal(extractContent({ message: { pollCreationMessageV3: { name: "Lunch?" } } }).text, "📊 Lunch?");
  assert.equal(extractContent({ message: { editedMessage: { message: { conversation: "fixed" } } } }).text, "fixed");
  assert.equal(extractContent({ message: { ptvMessage: {} } }).type, "VIDEO");
  assert.equal(shouldSkipMessage({ message: { messageContextInfo: {} } }), true);
});

test("savedContacts lists only address-book names, with the phone for LID keys", async () => {
  const { rememberContact, savedContacts } = await import("./chat-history.mjs");
  const store = storeFor("saved-session");
  rememberContact(store, { id: "971500000003@s.whatsapp.net", lid: "777@lid", name: "Meena Shop" });
  rememberContact(store, { id: "971500000004@s.whatsapp.net", notify: "Push only" });
  const rows = savedContacts("saved-session");
  assert.deepEqual(rows.map((row) => row.jid).sort(), ["777@lid", "971500000003@s.whatsapp.net"]);
  assert.equal(rows.find((row) => row.jid === "777@lid").phoneJid, "971500000003@s.whatsapp.net");
  assert.ok(rows.every((row) => row.name === "Meena Shop"));
});
