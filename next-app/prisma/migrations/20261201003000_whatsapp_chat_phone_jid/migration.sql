-- Phone-number jid for chats WhatsApp addresses by LID, so they can show the contact's name and merge with the phone chat. Additive only.
ALTER TABLE "whatsapp_chats" ADD COLUMN "phone_jid" TEXT;

CREATE INDEX "whatsapp_chats_connection_id_phone_jid_idx" ON "whatsapp_chats"("connection_id", "phone_jid");
