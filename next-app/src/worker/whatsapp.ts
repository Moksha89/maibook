import { db } from "../lib/db";
import { drainOutbox } from "../lib/services/whatsapp-outbox";
import { processWebhookEvents } from "../lib/services/whatsapp-inbox";
import { workerProviders } from "../lib/services/whatsapp-providers";
import { readEnv } from "../lib/whatsapp/config";
import { TokenBucket } from "../lib/whatsapp/rate-limit";

/** WhatsApp module worker step: process stored webhooks, then send due outbox rows within the rate limit. */
let bucket: TokenBucket | null = null;
let lastRun = 0;

export async function whatsappTick(workerId: string) {
  if (Date.now() - lastRun < 1000) return;
  lastRun = Date.now();
  try {
    const env = readEnv();
    await processWebhookEvents(db, { limit: 100, phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID });
    // Nothing is sent unless the Cloud API is switched on for this environment.
    if (!env.WHATSAPP_CLOUD_ENABLED) return;
    bucket ??= new TokenBucket(env.WHATSAPP_RATE_PER_SECOND);
    const counts = await drainOutbox(db, { workerId, providers: workerProviders(), bucket, limit: env.WHATSAPP_RATE_PER_SECOND });
    if (counts.sent || counts.dead || counts.retried) console.log(`WhatsApp outbox: ${counts.sent} sent, ${counts.retried} retrying, ${counts.dead} failed`);
  } catch (error) {
    console.error("WhatsApp tick failed:", error instanceof Error ? error.message : error);
  }
}
