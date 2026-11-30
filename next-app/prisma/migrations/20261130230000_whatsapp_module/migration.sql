-- WhatsApp module: new tables and enums only. No existing table or row is changed.
-- CreateEnum
CREATE TYPE "WaProvider" AS ENUM ('CLOUD', 'BAILEYS');

-- CreateEnum
CREATE TYPE "WaDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateEnum
CREATE TYPE "WaMessageKind" AS ENUM ('TEXT', 'TEMPLATE', 'IMAGE', 'DOCUMENT', 'AUDIO', 'VIDEO', 'STICKER', 'LOCATION', 'CONTACTS', 'INTERACTIVE', 'BUTTON', 'REACTION', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "WaMessageStatus" AS ENUM ('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED', 'RECEIVED');

-- CreateEnum
CREATE TYPE "WaOutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'DONE', 'DEAD');

-- CreateEnum
CREATE TYPE "WaWebhookStatus" AS ENUM ('PENDING', 'PROCESSING', 'PROCESSED', 'FAILED', 'REJECTED');

-- CreateTable
CREATE TABLE "wa_contacts" (
    "id" UUID NOT NULL,
    "wa_id" TEXT NOT NULL,
    "e164" TEXT NOT NULL,
    "profile_name" TEXT,
    "last_inbound_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wa_contacts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_messages" (
    "id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "provider" "WaProvider" NOT NULL DEFAULT 'CLOUD',
    "direction" "WaDirection" NOT NULL,
    "kind" "WaMessageKind" NOT NULL,
    "status" "WaMessageStatus" NOT NULL,
    "wamid" TEXT,
    "template_name" TEXT,
    "body" TEXT,
    "payload" JSONB NOT NULL,
    "error_code" INTEGER,
    "error_kind" TEXT,
    "error_message" TEXT,
    "idempotency_key" TEXT,
    "created_by_id" UUID,
    "sent_at" TIMESTAMPTZ(6),
    "delivered_at" TIMESTAMPTZ(6),
    "read_at" TIMESTAMPTZ(6),
    "failed_at" TIMESTAMPTZ(6),
    "received_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wa_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_outbox" (
    "id" UUID NOT NULL,
    "message_id" UUID NOT NULL,
    "status" "WaOutboxStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 6,
    "run_after" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "locked_by" TEXT,
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "wa_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_webhook_events" (
    "id" UUID NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "status" "WaWebhookStatus" NOT NULL DEFAULT 'PENDING',
    "raw_body" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "locked_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "received_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMPTZ(6),

    CONSTRAINT "wa_webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wa_status_events" (
    "id" UUID NOT NULL,
    "wamid" TEXT NOT NULL,
    "status" "WaMessageStatus" NOT NULL,
    "message_id" UUID,
    "event_id" UUID,
    "occurred_at" TIMESTAMPTZ(6) NOT NULL,
    "error_code" INTEGER,
    "error_message" TEXT,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wa_status_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "wa_contacts_wa_id_key" ON "wa_contacts"("wa_id");

-- CreateIndex
CREATE UNIQUE INDEX "wa_messages_wamid_key" ON "wa_messages"("wamid");

-- CreateIndex
CREATE UNIQUE INDEX "wa_messages_idempotency_key_key" ON "wa_messages"("idempotency_key");

-- CreateIndex
CREATE INDEX "wa_messages_contact_id_created_at_idx" ON "wa_messages"("contact_id", "created_at");

-- CreateIndex
CREATE INDEX "wa_messages_status_created_at_idx" ON "wa_messages"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "wa_outbox_message_id_key" ON "wa_outbox"("message_id");

-- CreateIndex
CREATE INDEX "wa_outbox_status_run_after_idx" ON "wa_outbox"("status", "run_after");

-- CreateIndex
CREATE UNIQUE INDEX "wa_webhook_events_dedupe_key_key" ON "wa_webhook_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "wa_webhook_events_status_received_at_idx" ON "wa_webhook_events"("status", "received_at");

-- CreateIndex
CREATE INDEX "wa_status_events_message_id_idx" ON "wa_status_events"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "wa_status_events_wamid_status_key" ON "wa_status_events"("wamid", "status");

-- AddForeignKey
ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "wa_contacts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_outbox" ADD CONSTRAINT "wa_outbox_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "wa_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_status_events" ADD CONSTRAINT "wa_status_events_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "wa_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wa_status_events" ADD CONSTRAINT "wa_status_events_event_id_fkey" FOREIGN KEY ("event_id") REFERENCES "wa_webhook_events"("id") ON DELETE SET NULL ON UPDATE CASCADE;

