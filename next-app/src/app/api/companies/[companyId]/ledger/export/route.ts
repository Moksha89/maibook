import { z } from "zod";

import { requireCompanyCapability, requirePermission } from "@/lib/auth/permissions";
import { buildLedgerExportFile, type LedgerExportFormat } from "@/lib/services/ledger-export-file";

export async function GET(request: Request, { params }: { params: Promise<{ companyId: string }> }) {
  await requirePermission("ledger.read");
  const { companyId } = await params;
  if (!z.string().uuid().safeParse(companyId).success) return new Response("Company not found", { status: 404 });
  await requireCompanyCapability(companyId, "entries_view");
  const search = new URL(request.url).searchParams;
  const agentParam = search.get("agent");
  const agentId = agentParam && z.string().uuid().safeParse(agentParam).success ? agentParam : undefined;
  const format: LedgerExportFormat = search.get("format") === "pdf" ? "pdf" : search.get("format") === "png" ? "png" : "csv";
  const file = await buildLedgerExportFile(companyId, agentId, format);
  if (!file) return new Response("Company not found", { status: 404 });
  return new Response(new Uint8Array(file.bytes), { headers: { "content-type": file.contentType, "content-disposition": `attachment; filename="${file.filename}"` } });
}
