"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { z } from "zod";

import { hasPermission, requireCompanyCapabilities, requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { readyProvider } from "@/lib/services/agent-report-send";
import { agentCompanyIdentifiers, agentScopeItems, loadScope, renderScopeCard, runSequential, type ScopeItem, type StepResult } from "@/lib/services/agent-scope-report";
import { sendMessageNow } from "@/lib/services/whatsapp-outbox";
import { readEnv } from "@/lib/whatsapp/config";
import { maskPhone, toE164 } from "@/lib/whatsapp/phone";

/**
 * Agents module → WhatsApp reports (company row, ID row, and the Companies / IDs tab header icons). Client calls use FormData on
 * purpose (ModSecurity rule 920420 rejects the text/plain body of plain-argument action calls).
 */
export interface AgentScopeStatus { ready: boolean; state: string; phone: string | null; phoneMasked: string | null; canSavePhone: boolean; count: number; skipped: number; labels: string[] }
export interface AgentScopeResult { status: "success" | "error"; message: string }

const idSchema = z.string().uuid();
const kindSchema = z.enum(["company", "id", "companies", "ids"]);

/** Pause between two bulk sends (about 1.5 s). WHATSAPP_BULK_GAP_MS overrides it (tests use 0). */
function bulkGapMs() {
  const value = Number(process.env.WHATSAPP_BULK_GAP_MS ?? 1500);
  return Number.isFinite(value) && value >= 0 ? value : 1500;
}

async function canAccess(companyId: string) {
  try { await requireCompanyCapabilities(companyId, "reports_send", "entries_view"); return true; } catch { return false; }
}

async function scope(formData: FormData) {
  await requirePermission("agents.read");
  await requirePermission("ledger.read");
  await requirePermission("reports.whatsapp");
  const agentId = String(formData.get("agentId") ?? "");
  const kind = kindSchema.safeParse(formData.get("kind"));
  if (!idSchema.safeParse(agentId).success || !kind.success) throw new Error("Agent not found.");
  const agent = await db.agent.findFirst({ where: { id: agentId, deletedAt: null }, select: { id: true, name: true, phone: true } });
  if (!agent) throw new Error("Agent not found.");
  let items: ScopeItem[];
  if (kind.data === "company") {
    const companyId = String(formData.get("companyId") ?? "");
    if (!idSchema.safeParse(companyId).success) throw new Error("Agent not found.");
    await requireCompanyCapabilities(companyId, "reports_send", "entries_view");
    const link = await db.companyAgent.findFirst({ where: { companyId, agentId, removedAt: null, company: { deletedAt: null } }, select: { company: { select: { name: true } } } });
    if (!link) throw new Error("Agent not found in this company.");
    items = [{ kind: "company", companyId, label: link.company.name }];
  } else if (kind.data === "id") {
    const identifierId = String(formData.get("identifierId") ?? "");
    if (!idSchema.safeParse(identifierId).success) throw new Error("ID not found.");
    // Any ID of this agent in that company: held now, or one the agent held before / settled on (shown red "[ID]" in the table).
    const row = await db.agentIdentifier.findFirst({ where: { id: identifierId, deletedAt: null, companyId: { not: null } }, select: { id: true, value: true, companyId: true } });
    if (!row?.companyId || !(await agentCompanyIdentifiers(agentId, [row.companyId])).get(row.companyId)?.some((known) => known.id === row.id)) throw new Error("ID not found for this agent.");
    await requireCompanyCapabilities(row.companyId, "reports_send", "entries_view");
    items = [{ kind: "id", companyId: row.companyId, identifierId: row.id, label: row.value }];
  } else {
    items = await agentScopeItems(agentId, kind.data, canAccess);
  }
  return { agent, kind: kind.data, items, bulk: kind.data === "companies" || kind.data === "ids" };
}

function normalized(phone: string | null | undefined) {
  if (!phone) return null;
  try { return toE164(phone, readEnv().WHATSAPP_DEFAULT_COUNTRY_CODE); } catch { return null; }
}

/** What the pop-up shows before anything is sent: WhatsApp readiness, the number, and how many reports it would send (items with entries). */
export async function agentScopeStatusAction(formData: FormData): Promise<AgentScopeStatus> {
  const { agent, items } = await scope(formData);
  const [{ provider, state }, canSavePhone] = await Promise.all([readyProvider(), hasPermission("agents.update")]);
  const labels: string[] = [];
  for (const item of items) {
    const data = await loadScope(agent.id, item);
    if (data && data.count > 0) labels.push(item.label);
  }
  const phone = normalized(agent.phone);
  return { ready: Boolean(provider), state, phone, phoneMasked: phone ? maskPhone(phone) : null, canSavePhone, count: labels.length, skipped: items.length - labels.length, labels };
}

const sendSchema = z.object({ key: z.string().uuid(), confirm: z.string().optional() });

/**
 * Sends the report(s): caption + coloured card image per company / ID, one after another with a short gap. Companies / IDs with no
 * entries are skipped. Bulk sends need the pop-up's confirm. Every send is a recorded WhatsApp message (delivery history).
 */
export async function sendAgentScopeWhatsAppAction(_: AgentScopeResult | null, formData: FormData): Promise<AgentScopeResult> {
  try {
    const { agent, items, bulk } = await scope(formData);
    const session = await requireSession();
    const parsed = sendSchema.safeParse({ key: formData.get("key"), confirm: formData.get("confirm") ?? undefined });
    if (!parsed.success) return { status: "error", message: "Could not send." };
    if (bulk && parsed.data.confirm !== "1") return { status: "error", message: "Confirm to send these reports." };
    const env = readEnv();
    const to = normalized(agent.phone);
    if (!to) return { status: "error", message: "No WhatsApp number saved" };
    const { provider, state } = await readyProvider();
    if (!provider) return { status: "error", message: state };

    let lastError = "";
    const step = async (item: ScopeItem): Promise<StepResult> => {
      const data = await loadScope(agent.id, item);
      if (!data || data.count === 0) return "skipped";
      const png = await renderScopeCard(data);
      const result = await sendMessageNow(db, provider, {
        to,
        content: { kind: "image", media: { base64: Buffer.from(png).toString("base64"), mimeType: "image/png", filename: `${data.agentName}.png` }, caption: data.caption },
        idempotencyKey: `agent-scope:${parsed.data.key}:${item.kind}:${item.companyId}:${item.identifierId ?? ""}`,
        createdById: session.userId,
        defaultCountryCode: env.WHATSAPP_DEFAULT_COUNTRY_CODE,
      });
      await db.auditLog.create({ data: { actorId: session.userId, companyId: item.companyId, action: result.error ? "whatsapp.agent_report.failed" : "whatsapp.agent_report.sent", entityType: "WaMessage", entityId: result.message.id, requestId: randomUUID(), newValues: { agentId: agent.id, scope: item.kind, identifierId: item.identifierId ?? null, provider: provider.id, to: maskPhone(to) } } });
      if (result.error) { lastError = result.error; return "failed"; }
      return "sent";
    };
    const tally = await runSequential(items, step, bulk ? bulkGapMs() : 0);
    revalidatePath(`/agents/${agent.id}`);

    if (!bulk) {
      if (tally.failed) return { status: "error", message: `Failed: ${lastError || "could not send"}` };
      if (tally.skipped) return { status: "error", message: "No entries to send." };
      return { status: "success", message: `Sent to ${maskPhone(to)}` };
    }
    if (!tally.sent && !tally.failed) return { status: "error", message: "No entries to send." };
    const parts = [`${tally.sent} sent`, ...(tally.failed ? [`${tally.failed} failed`] : []), ...(tally.skipped ? [`${tally.skipped} skipped`] : [])];
    return { status: tally.failed ? "error" : "success", message: parts.join(", ") };
  } catch (error) {
    const digest = (error as { digest?: string } | null)?.digest ?? "";
    if (digest.startsWith("NEXT_")) throw error;
    return { status: "error", message: error instanceof Error ? error.message : "Could not send." };
  }
}
