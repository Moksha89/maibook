import { z } from "zod";

import { requirePartnerCapabilities, requirePartnerFeature } from "@/lib/auth/partner-access";
import { requirePermission } from "@/lib/auth/permissions";
import { requireSession } from "@/lib/auth/session";
import { db } from "@/lib/db";
import { agentFileBaseName, longDateKolkata } from "@/lib/services/agent-report-send";
import { loadPartnerLedger } from "@/lib/services/partner-ledger";
import { balanceLabel, PARTNER_COLUMNS, partnerCardRows, partnerCsv } from "@/lib/services/partner-report";
import { PARTNER_LAYOUT, renderAgentLedgerPdf, renderAgentLedgerPng } from "@/lib/services/report-render";

/** Partner ledger download (`?format=png|pdf|csv`): every row, partner name + entry count, coloured PNG/PDF, plain CSV. */
export async function GET(request: Request, { params }: { params: Promise<{ ownerId: string }> }) {
  await requirePartnerFeature();
  await requirePermission("owners.read");
  const { ownerId } = await params;
  if (!z.string().uuid().safeParse(ownerId).success) return new Response("Partner not found", { status: 404 });
  await requirePartnerCapabilities(ownerId, "reports_view", "entries_view");
  const format = new URL(request.url).searchParams.get("format") ?? "pdf";
  if (!["pdf", "png", "csv"].includes(format)) return new Response("Unknown format", { status: 400 });
  const session = await requireSession();
  const superAdmin = session.user.roles.some(({ role }) => role.key === "superadmin");
  const accessible = await db.company.findMany({ where: { deletedAt: null, ...(superAdmin ? {} : { userAccess: { some: { userId: session.userId } } }) }, select: { id: true, name: true } });
  const data = await loadPartnerLedger(ownerId, accessible);
  if (!data) return new Response("Partner not found", { status: 404 });
  const name = `${agentFileBaseName(data.owner.name)} ${longDateKolkata()}`;
  const disposition = (extension: string) => `attachment; filename="${name.replace(/[^\x20-\x7e]/g, "")}.${extension}"; filename*=UTF-8''${encodeURIComponent(`${name}.${extension}`)}`;
  const headers = (type: string, extension: string) => ({ "content-type": type, "content-disposition": disposition(extension), "cache-control": "private, no-store" });
  if (format === "csv") return new Response(partnerCsv(data.ledger), { headers: headers("text/csv; charset=utf-8", "csv") });
  const card = { title: data.owner.name, subtitle: `Partner ledger · ${data.ledger.length} entr${data.ledger.length === 1 ? "y" : "ies"}`, closingBalance: data.balance, closingLabel: balanceLabel(data.balance), columns: [...PARTNER_COLUMNS], rows: partnerCardRows(data.ledger), layout: PARTNER_LAYOUT };
  if (format === "png") return new Response(new Uint8Array(await renderAgentLedgerPng({ ...card, rowLimit: 100000 })), { headers: headers("image/png", "png") });
  return new Response(new Uint8Array(await renderAgentLedgerPdf(card)), { headers: headers("application/pdf", "pdf") });
}
