"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requirePartnerCapabilities, requirePartnerFeature } from "@/lib/auth/partner-access";
import { requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { agentReportFileName, readyProvider } from "@/lib/services/agent-report-send";
import { loadPartnerLedger } from "@/lib/services/partner-ledger";
import { balanceLabel, PARTNER_COLUMNS, partnerCaption, partnerCardRows, partnerSendRows } from "@/lib/services/partner-report";
import { PARTNER_LAYOUT, renderAgentLedgerPng } from "@/lib/services/report-render";
import { sendMessageNow } from "@/lib/services/whatsapp-outbox";
import { readEnv } from "@/lib/whatsapp/config";
import { maskPhone, toE164 } from "@/lib/whatsapp/phone";

/**
 * Partner page → WhatsApp report (same pop-up and delivery flow as the agent / company sends): the partner's STORED primary number only
 * (shown masked, never editable here), caption + coloured card of the newest 20 entries, recorded as a WhatsApp message (delivery history,
 * file copy in storage/wa-outbound/). Needs the role's "Send WhatsApp reports" switch AND the partner grant's Send WhatsApp + entries view.
 */
export interface PartnerWhatsAppStatus { ready: boolean; state: string; phone: string | null; phoneMasked: string | null; count: number }
export interface PartnerWhatsAppResult { status: "success" | "error"; message: string }

const idSchema = z.string().uuid();

async function scope(formData: FormData) {
  await requirePermission("owners.read");
  await requirePermission("reports.whatsapp");
  const ownerId = String(formData.get("ownerId") ?? "");
  if (!idSchema.safeParse(ownerId).success) throw new Error("Partner not found.");
  await requirePartnerCapabilities(ownerId, "reports_send", "entries_view");
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const accessible = await db.company.findMany({ where: { deletedAt: null, ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }) }, select: { id: true, name: true } });
  const data = await loadPartnerLedger(ownerId, accessible);
  if (!data) throw new Error("Partner not found.");
  return { session, data };
}

function storedNumber(phoneNumbers: { phone: string; isPrimary: boolean }[]) {
  const phone = (phoneNumbers.find((row) => row.isPrimary) ?? phoneNumbers[0])?.phone;
  if (!phone) return null;
  try { return toE164(phone, readEnv().WHATSAPP_DEFAULT_COUNTRY_CODE); } catch { return null; }
}

/** What the pop-up shows before anything is sent: WhatsApp readiness, the masked stored number and how many entries the card carries. */
export async function partnerWhatsAppStatusAction(formData: FormData): Promise<PartnerWhatsAppStatus> {
  await requirePartnerFeature();

  const { data } = await scope(formData);
  const { provider, state } = await readyProvider();
  const phone = storedNumber(data.owner.phoneNumbers);
  return { ready: Boolean(provider), state, phone, phoneMasked: phone ? maskPhone(phone) : null, count: data.ledger.length };
}

const sendSchema = z.object({ key: z.string().uuid() });

export async function sendPartnerWhatsAppAction(_: PartnerWhatsAppResult | null, formData: FormData): Promise<PartnerWhatsAppResult> {
  await requirePartnerFeature();

  try {
    const { session, data } = await scope(formData);
    const parsed = sendSchema.safeParse({ key: formData.get("key") });
    if (!parsed.success) return { status: "error", message: "Could not send." };
    // Never a number from the form: only the partner's saved number.
    const to = storedNumber(data.owner.phoneNumbers);
    if (!to) return { status: "error", message: "No WhatsApp number saved" };
    if (!data.ledger.length) return { status: "error", message: "No entries to send." };
    const { provider, state } = await readyProvider();
    if (!provider) return { status: "error", message: state };
    const env = readEnv();
    const png = await renderAgentLedgerPng({ title: `${data.owner.name} entries`, closingBalance: data.balance, closingLabel: balanceLabel(data.balance), columns: [...PARTNER_COLUMNS], rows: partnerCardRows(partnerSendRows(data.ledger)), layout: PARTNER_LAYOUT });
    const result = await sendMessageNow(db, provider, {
      to,
      content: { kind: "image", media: { base64: Buffer.from(png).toString("base64"), mimeType: "image/png", filename: agentReportFileName(data.owner.name, "png") }, caption: partnerCaption(data.owner.name, data.balance) },
      idempotencyKey: `partner-report:${parsed.data.key}:${data.owner.id}`,
      createdById: session.userId,
      defaultCountryCode: env.WHATSAPP_DEFAULT_COUNTRY_CODE,
    });
    await db.auditLog.create({ data: { actorId: session.userId, companyId: null, action: result.error ? "whatsapp.partner_report.failed" : "whatsapp.partner_report.sent", entityType: "WaMessage", entityId: result.message.id, requestId: randomUUID(), newValues: { ownerId: data.owner.id, provider: provider.id, to: maskPhone(to) } } });
    revalidatePath(`/owners/${data.owner.id}`);
    if (result.error) return { status: "error", message: `Failed: ${result.error}` };
    return { status: "success", message: `Sent to ${maskPhone(to)}` };
  } catch (error) {
    const digest = (error as { digest?: string } | null)?.digest ?? "";
    if (digest.startsWith("NEXT_")) throw error;
    return { status: "error", message: error instanceof Error ? error.message : "Could not send." };
  }
}
