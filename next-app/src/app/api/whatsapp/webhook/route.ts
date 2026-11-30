import { db } from "@/lib/db";
import { recordWebhookEvent } from "@/lib/services/whatsapp-inbox";
import { readEnv } from "@/lib/whatsapp/config";
import { verifyChallenge, verifySignature } from "@/lib/whatsapp/webhook/signature";

/**
 * Meta WhatsApp Cloud API webhook (callback URL https://maibook.co/api/whatsapp/webhook).
 * GET: subscription handshake. POST: verify X-Hub-Signature-256 on the raw body, store once, answer 200.
 * Parsing and DB updates happen in the worker (processWebhookEvents), so Meta always gets a fast answer.
 */
export const dynamic = "force-dynamic";
const MAX_BODY = 1_000_000;

function settings() {
  try { const env = readEnv(); return { secret: env.WHATSAPP_APP_SECRET ?? "", verifyToken: env.WHATSAPP_WEBHOOK_VERIFY_TOKEN ?? "" }; }
  catch { return { secret: "", verifyToken: "" }; }
}

export async function GET(request: Request) {
  const challenge = verifyChallenge(new URL(request.url).searchParams, settings().verifyToken);
  if (!challenge) return new Response("Forbidden", { status: 403 });
  return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
}

export async function POST(request: Request) {
  const { secret } = settings();
  if (!secret) return Response.json({ error: "Not configured" }, { status: 503 });
  const length = Number(request.headers.get("content-length") || 0);
  if (length > MAX_BODY) return Response.json({ error: "Too large" }, { status: 413 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: "Too large" }, { status: 413 });
  if (!verifySignature(raw, request.headers.get("x-hub-signature-256"), secret)) return Response.json({ error: "Invalid signature" }, { status: 401 });
  try { await recordWebhookEvent(db, raw); }
  catch (error) {
    console.error("WhatsApp webhook store failed:", error instanceof Error ? error.message : error);
    return Response.json({ error: "Retry" }, { status: 500 });
  }
  return Response.json({ ok: true });
}
