"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { hasPermission, requireCompanyAccess, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { agentReportCaption } from "@/lib/services/agent-report-caption";
import { ledgerExportLines, ledgerExportTable } from "@/lib/services/ledger-export";
import { renderPng } from "@/lib/services/report-render";
import { sendMessageNow } from "@/lib/services/whatsapp-outbox";
import { cloudProvider, linkedDeviceProvider } from "@/lib/services/whatsapp-providers";
import { activeProvider, readEnv } from "@/lib/whatsapp/config";
import { maskPhone, toE164 } from "@/lib/whatsapp/phone";
import type { OutboundContent, WhatsAppProvider } from "@/lib/whatsapp/types";

/**
 * Agent entries page → WhatsApp. Client calls use FormData on purpose (ModSecurity rule 920420 rejects the
 * text/plain body of plain-argument action calls). Sends go through the WhatsApp module's active provider.
 */
export interface AgentWhatsAppStatus { ready: boolean; state: string; phone: string | null; phoneMasked: string | null; canSavePhone: boolean }
export interface AgentWhatsAppResult { status: "success" | "error"; message: string }

const idSchema = z.string().uuid();

async function scope(formData: FormData) {
  await requirePermission("ledger.read");
  await requirePermission("whatsapp.send");
  const companyId = String(formData.get("companyId") ?? "");
  const agentId = String(formData.get("agentId") ?? "");
  if (!idSchema.safeParse(companyId).success || !idSchema.safeParse(agentId).success) throw new Error("Agent not found.");
  await requireCompanyAccess(companyId, "READ");
  const link = await db.companyAgent.findFirst({ where: { companyId, agentId, removedAt: null, agent: { deletedAt: null }, company: { deletedAt: null } }, select: { agent: { select: { id: true, name: true, phone: true } } } });
  if (!link) throw new Error("Agent not found in this company.");
  return { companyId, agentId, agent: link.agent };
}

/** The module's active provider and whether it can send right now. Never logs in or out. */
async function readyProvider(): Promise<{ provider: WhatsAppProvider | null; state: string }> {
  if (activeProvider() === "cloud") {
    const cloud = cloudProvider();
    if (!cloud) return { provider: null, state: "WhatsApp Cloud API not configured" };
    if (!readEnv().WHATSAPP_CLOUD_ENABLED) return { provider: null, state: "WhatsApp delivery is off" };
    return { provider: cloud, state: "Connected" };
  }
  const linked = linkedDeviceProvider();
  const snapshot = await linked.connection().catch(() => null);
  if (!snapshot) return { provider: null, state: "WhatsApp status unavailable" };
  if (snapshot.status === "CONNECTED") return { provider: linked, state: "Connected" };
  const label: Record<string, string> = { DISABLED: "WhatsApp delivery is off", UNREACHABLE: "WhatsApp service offline", INITIALIZING: "WhatsApp is connecting", QR_READY: "WhatsApp not linked", DISCONNECTED: "WhatsApp not connected", FAILED: "WhatsApp connection failed" };
  return { provider: null, state: label[snapshot.status] ?? "WhatsApp not connected" };
}

function normalized(phone: string | null | undefined) {
  if (!phone) return null;
  try { return toE164(phone, readEnv().WHATSAPP_DEFAULT_COUNTRY_CODE); } catch { return null; }
}

export async function agentWhatsAppStatusAction(formData: FormData): Promise<AgentWhatsAppStatus> {
  const { agent } = await scope(formData);
  const [{ provider, state }, canSavePhone] = await Promise.all([readyProvider(), hasPermission("agents.update")]);
  const phone = normalized(agent.phone);
  return { ready: Boolean(provider), state, phone, phoneMasked: phone ? maskPhone(phone) : null, canSavePhone };
}

const sendSchema = z.object({ mode: z.enum(["text", "image", "both"]), recipient: z.string().trim().max(32).optional().default(""), savePhone: z.string().optional(), key: z.string().uuid() });

export async function sendAgentReportWhatsAppAction(_: AgentWhatsAppResult | null, formData: FormData): Promise<AgentWhatsAppResult> {
  try {
    const { companyId, agentId, agent } = await scope(formData);
    const session = await requireSession();
    const parsed = sendSchema.safeParse({ mode: formData.get("mode"), recipient: formData.get("recipient") ?? "", savePhone: formData.get("savePhone") ?? undefined, key: formData.get("key") });
    if (!parsed.success) return { status: "error", message: "Choose what to send." };
    const env = readEnv();
    const typed = parsed.data.recipient;
    let to: string;
    try { to = toE164(typed || agent.phone || "", env.WHATSAPP_DEFAULT_COUNTRY_CODE); }
    catch (error) { return { status: "error", message: typed || agent.phone ? (error instanceof Error ? error.message : "Invalid number.") : "No WhatsApp number for this agent." }; }
    const { provider, state } = await readyProvider();
    if (!provider) return { status: "error", message: state };

    const loaded = await ledgerExportLines(companyId, agentId);
    if (!loaded) return { status: "error", message: "Company not found." };
    const { table, balance } = await ledgerExportTable(companyId, agentId, loaded);
    const caption = agentReportCaption({ agentName: agent.name, companyName: loaded.company.name, lines: loaded.lines, balance });
    const mode = parsed.data.mode;
    let content: OutboundContent;
    if (mode === "text") content = { kind: "text", body: caption };
    else {
      const png = await renderPng(table);
      content = { kind: "image", media: { base64: Buffer.from(png).toString("base64"), mimeType: "image/png", filename: `${loaded.name}.png` }, ...(mode === "both" ? { caption } : {}) };
    }

    if (typed && parsed.data.savePhone === "1" && normalized(agent.phone) !== to && await hasPermission("agents.update")) {
      await db.agent.update({ where: { id: agent.id }, data: { phone: to } });
      await db.auditLog.create({ data: { actorId: session.userId, companyId, action: "agent.update", entityType: "Agent", entityId: agent.id, requestId: randomUUID(), oldValues: { phone: agent.phone }, newValues: { phone: to } } });
    }

    const result = await sendMessageNow(db, provider, { to, content, idempotencyKey: `agent-report:${parsed.data.key}`, createdById: session.userId, defaultCountryCode: env.WHATSAPP_DEFAULT_COUNTRY_CODE });
    await db.auditLog.create({ data: { actorId: session.userId, companyId, action: result.error ? "whatsapp.agent_report.failed" : "whatsapp.agent_report.sent", entityType: "WaMessage", entityId: result.message.id, requestId: randomUUID(), newValues: { agentId, mode, provider: provider.id, to: maskPhone(to) } } });
    revalidatePath(`/companies/${companyId}`);
    if (result.error) return { status: "error", message: `Failed: ${result.error}` };
    return { status: "success", message: `Sent to ${maskPhone(to)}` };
  } catch (error) {
    const digest = (error as { digest?: string } | null)?.digest ?? "";
    if (digest.startsWith("NEXT_")) throw error;
    return { status: "error", message: error instanceof Error ? error.message : "Could not send." };
  }
}
