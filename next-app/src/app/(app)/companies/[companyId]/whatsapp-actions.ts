"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { hasPermission, requireCompanyCapabilities, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { agentReportCaption, agentReportShortCaption } from "@/lib/services/agent-report-caption";
import { ledgerExportLines, ledgerExportTable } from "@/lib/services/ledger-export";
type LedgerExportFormat = "png" | "pdf" | "csv";
import { agentReportFileName, readyProvider } from "@/lib/services/agent-report-send";
import { renderAgentSendCard, renderAgentSendCardPdf, renderAgentSendCsv } from "@/lib/services/agent-report-card";
import { sendMessageNow } from "@/lib/services/whatsapp-outbox";
import { readEnv } from "@/lib/whatsapp/config";
import { maskPhone, toE164 } from "@/lib/whatsapp/phone";
import type { OutboundContent } from "@/lib/whatsapp/types";

/**
 * Agent entries page → WhatsApp. Client calls use FormData on purpose (ModSecurity rule 920420 rejects the
 * text/plain body of plain-argument action calls). Sends go through the WhatsApp module's active provider.
 */
export interface AgentWhatsAppStatus { ready: boolean; state: string; phone: string | null; phoneMasked: string | null; canSavePhone: boolean }
export interface AgentWhatsAppResult { status: "success" | "error"; message: string }

const idSchema = z.string().uuid();

async function scope(formData: FormData) {
  await requirePermission("ledger.read");
  await requirePermission("reports.whatsapp");
  const companyId = String(formData.get("companyId") ?? "");
  const agentId = String(formData.get("agentId") ?? "");
  if (!idSchema.safeParse(companyId).success || !idSchema.safeParse(agentId).success) throw new Error("Agent not found.");
  await requireCompanyCapabilities(companyId, "reports_send", "entries_view");
  const link = await db.companyAgent.findFirst({ where: { companyId, agentId, removedAt: null, agent: { deletedAt: null }, company: { deletedAt: null } }, select: { agent: { select: { id: true, name: true, phone: true } } } });
  if (!link) throw new Error("Agent not found in this company.");
  return { companyId, agentId, agent: link.agent };
}

/** Bold caption lines for an agent: name, the IDs connected with this company, balance. */
async function agentCaption(companyId: string, agentId: string, agentName: string, balance: number) {
  const identifiers = await db.agentIdentifier.findMany({ where: { companyId, deletedAt: null, OR: [{ agentId }, { agentAssignments: { some: { agentId, effectiveTo: null } } }] }, select: { value: true }, orderBy: { value: "asc" } });
  return agentReportShortCaption({ agentName, ids: identifiers.map((row) => row.value), balance });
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

const sendSchema = z.object({ mode: z.enum(["text", "image", "both"]), key: z.string().uuid() });

export async function sendAgentReportWhatsAppAction(_: AgentWhatsAppResult | null, formData: FormData): Promise<AgentWhatsAppResult> {
  try {
    const { companyId, agentId, agent } = await scope(formData);
    const session = await requireSession();
    const parsed = sendSchema.safeParse({ mode: formData.get("mode"), key: formData.get("key") });
    if (!parsed.success) return { status: "error", message: "Choose what to send." };
    const env = readEnv();
    const to = normalized(agent.phone);
    if (!to) return { status: "error", message: "No WhatsApp number saved" };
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
      // Same entries card as the company page, page 1 only (WHATSAPP_SEND_FIRST_PAGE_ONLY), no export/WhatsApp buttons or filter.
      const png = await renderAgentSendCard({ agentName: agent.name, balance, loaded, table });
      content = { kind: "image", media: { base64: Buffer.from(png).toString("base64"), mimeType: "image/png", filename: `${loaded.name}.png` }, ...(mode === "both" ? { caption: await agentCaption(companyId, agentId, agent.name, balance) } : {}) };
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

const exportSchema = z.object({ format: z.enum(["png", "pdf", "csv"]), key: z.string().uuid() });

/**
 * "Send to WhatsApp" from the PNG / PDF / CSV icons: sends the exact file the icon downloads (full report, every page)
 * through the same send path as the WhatsApp icon, with the bold name / IDs / balance caption.
 */
export async function sendAgentExportWhatsAppAction(_: AgentWhatsAppResult | null, formData: FormData): Promise<AgentWhatsAppResult> {
  try {
    const { companyId, agentId, agent } = await scope(formData);
    const session = await requireSession();
    const parsed = exportSchema.safeParse({ format: formData.get("format"), key: formData.get("key") });
    if (!parsed.success) return { status: "error", message: "Choose a file to send." };
    const env = readEnv();
    const to = normalized(agent.phone);
    if (!to) return { status: "error", message: "No WhatsApp number saved" };
    const { provider, state } = await readyProvider();
    if (!provider) return { status: "error", message: state };

    const format: LedgerExportFormat = parsed.data.format;
    const loaded = await ledgerExportLines(companyId, agentId);
    if (!loaded) return { status: "error", message: "Company not found." };
    const link = await db.companyAgent.findFirst({ where: { companyId, agentId }, select: { currentBalance: true } });
    const balance = link ? Number(link.currentBalance) : loaded.lines.length ? Number(loaded.lines[loaded.lines.length - 1].closingBalance) : 0;
    const caption = await agentCaption(companyId, agentId, agent.name, balance);
    // WhatsApp copies only: entries-card look, agent name only, first page only. Downloads keep the existing files.
    let bytes: Uint8Array;
    if (format === "csv") bytes = renderAgentSendCsv(loaded);
    else {
      const { table } = await ledgerExportTable(companyId, agentId, loaded);
      const card = await renderAgentSendCard({ agentName: agent.name, balance, loaded, table });
      bytes = format === "pdf" ? await renderAgentSendCardPdf(card) : card;
    }
    // The file arrives named after the agent and the date ("Prasanna H December 3rd, 2026.pdf"); the bytes are identical to the download.
    const fileName = agentReportFileName(agent.name, format);
    const media = { base64: Buffer.from(bytes).toString("base64"), mimeType: format === "csv" ? "text/csv" : format === "pdf" ? "application/pdf" : "image/png", filename: fileName };
    const content: OutboundContent = format === "png" ? { kind: "image", media, caption } : { kind: "document", media, filename: fileName, caption };

    const result = await sendMessageNow(db, provider, { to, content, idempotencyKey: `agent-export:${parsed.data.key}`, createdById: session.userId, defaultCountryCode: env.WHATSAPP_DEFAULT_COUNTRY_CODE });
    await db.auditLog.create({ data: { actorId: session.userId, companyId, action: result.error ? "whatsapp.agent_report.failed" : "whatsapp.agent_report.sent", entityType: "WaMessage", entityId: result.message.id, requestId: randomUUID(), newValues: { agentId, mode: `file:${format}`, provider: provider.id, to: maskPhone(to) } } });
    revalidatePath(`/companies/${companyId}`);
    if (result.error) return { status: "error", message: `Failed: ${result.error}` };
    return { status: "success", message: `${format.toUpperCase()} sent to ${maskPhone(to)}` };
  } catch (error) {
    const digest = (error as { digest?: string } | null)?.digest ?? "";
    if (digest.startsWith("NEXT_")) throw error;
    return { status: "error", message: error instanceof Error ? error.message : "Could not send." };
  }
}
