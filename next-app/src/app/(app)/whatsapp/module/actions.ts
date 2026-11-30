"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import QRCode from "qrcode";

import type { ActionState } from "@/lib/actions/types";
import { requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { enqueueMessage } from "@/lib/services/whatsapp-outbox";
import { cloudProvider, linkedDeviceProvider } from "@/lib/services/whatsapp-providers";
import { testSendSchema } from "@/lib/validation/whatsapp";
import { activeProvider, cloudHealthy, readEnv } from "@/lib/whatsapp/config";
import { controlView, type ControlView } from "@/lib/whatsapp/connection";
import { WhatsAppError } from "@/lib/whatsapp/errors";
import { toE164 } from "@/lib/whatsapp/phone";
import { templateMessage } from "@/lib/whatsapp/templates";

export interface ConnectionState { view: ControlView; qrDataUrl: string | null; qrKey: string | null; phone: string | null; error: string | null }

async function audit(action: string, newValues?: Record<string, string>) {
  const session = await requireSession();
  await db.auditLog.create({ data: { actorId: session.userId, action, entityType: "WhatsAppModule", requestId: randomUUID(), ...(newValues ? { newValues } : {}) } });
}

/**
 * Client-called actions take FormData on purpose: Next sends plain-argument action calls as text/plain, which the
 * server's ModSecurity (OWASP CRS rule 920420) rejects with 403 before the app sees them. FormData goes multipart.
 */
function providerOf(input: FormData | "cloud" | "baileys"): "cloud" | "baileys" {
  const value = typeof input === "string" ? input : input.get("provider");
  return value === "cloud" ? "cloud" : "baileys";
}

/** Current connection state for one provider. Polled by the Login pop-up every 2 s so a rotated QR shows at once. */
export async function connectionStateAction(input: FormData | "cloud" | "baileys"): Promise<ConnectionState> {
  await requirePermission("whatsapp.read");
  const provider = providerOf(input);
  if (provider === "cloud") {
    const snapshot = { provider: "cloud" as const, status: cloudHealthy() ? "CONNECTED" as const : "NOT_CONFIGURED" as const, deliveryEnabled: readEnv().WHATSAPP_CLOUD_ENABLED, configured: cloudHealthy() };
    return { view: controlView(snapshot), qrDataUrl: null, qrKey: null, phone: null, error: null };
  }
  const snapshot = await linkedDeviceProvider().connection();
  const view = controlView(snapshot);
  const qrDataUrl = view.qr && snapshot.qr ? await QRCode.toDataURL(snapshot.qr, { width: 220, margin: 1, errorCorrectionLevel: "M" }) : null;
  return { view, qrDataUrl, qrKey: view.qr && snapshot.qr ? snapshot.qr.slice(-24) : null, phone: snapshot.phoneNumber ?? null, error: snapshot.lastError ?? null };
}

/** Initiate a linked-device login (bridge /initialize). Never called by tests against the live bridge. */
export async function linkedLoginAction(_formData?: FormData): Promise<ConnectionState> {
  void _formData;
  await requirePermission("whatsapp.connect");
  let error: string | null = null;
  try { await linkedDeviceProvider().login(); await audit("whatsapp.module.login"); }
  catch (thrown) { error = thrown instanceof Error ? thrown.message : "Login failed."; }
  const state = await connectionStateAction("baileys");
  return { ...state, error: error ?? state.error };
}

export async function linkedLogoutAction(_: ActionState, _formData: FormData): Promise<ActionState> {
  void _formData;
  await requirePermission("whatsapp.disconnect");
  await linkedDeviceProvider().logout();
  await audit("whatsapp.module.logout");
  revalidatePath("/whatsapp/module");
  revalidatePath("/whatsapp");
  return { status: "success", message: "Logged out." };
}

/** Queues one test message to an own number from WHATSAPP_TEST_RECIPIENTS. The worker sends it. */
export async function sendTestAction(_: ActionState, formData: FormData): Promise<ActionState> {
  await requirePermission("whatsapp.send");
  const session = await requireSession();
  const parsed = testSendSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { status: "error", message: parsed.error.issues[0]?.message };
  const env = readEnv();
  const allowed = new Set((env.WHATSAPP_TEST_RECIPIENTS ?? "").split(/[\s,;]+/).filter(Boolean).map((value) => { try { return toE164(value, env.WHATSAPP_DEFAULT_COUNTRY_CODE); } catch { return ""; } }));
  let to: string;
  try { to = toE164(parsed.data.recipient, env.WHATSAPP_DEFAULT_COUNTRY_CODE); } catch (error) { return { status: "error", message: error instanceof Error ? error.message : "Invalid number." }; }
  if (!allowed.has(to)) return { status: "error", message: "Not an own test number." };
  const provider = activeProvider();
  if (provider === "cloud" && !cloudProvider()) return { status: "error", message: "Cloud API not configured." };
  try {
    const content = parsed.data.mode === "TEXT" ? { kind: "text" as const, body: parsed.data.body } : templateMessage(parsed.data.template, parsed.data.params.split("|").map((value) => value.trim()).filter(Boolean));
    const { message } = await enqueueMessage(db, { to, content, provider: provider === "cloud" ? "CLOUD" : "BAILEYS", createdById: session.userId, defaultCountryCode: env.WHATSAPP_DEFAULT_COUNTRY_CODE, maxAttempts: env.WHATSAPP_MAX_ATTEMPTS, ...(parsed.data.mode === "TEXT" ? { fallbackTemplate: { name: "maibook_test", params: [] } } : {}) });
    await db.auditLog.create({ data: { actorId: session.userId, action: "whatsapp.module.test", entityType: "WaMessage", entityId: message.id, requestId: randomUUID(), newValues: { mode: parsed.data.mode, provider } } });
  } catch (error) {
    return { status: "error", message: error instanceof WhatsAppError || error instanceof Error ? error.message : "Could not queue." };
  }
  revalidatePath("/whatsapp/module");
  return { status: "success", message: "Queued." };
}
