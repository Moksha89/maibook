import { z } from "zod";

import { requireCompanyAccess, requirePermission } from "@/lib/auth/permissions";
import { csvCell } from "@/lib/csv";
import { ledgerExportLines, ledgerExportTable } from "@/lib/services/ledger-export";
import { renderPdf, renderPng } from "@/lib/services/report-render";
import { whole, dayStamp } from "@/lib/format";

export async function GET(request: Request, { params }: { params: Promise<{ companyId: string }> }) {
  await requirePermission("ledger.read");
  const { companyId } = await params;
  if (!z.string().uuid().safeParse(companyId).success) return new Response("Company not found", { status: 404 });
  await requireCompanyAccess(companyId, "READ");
  const agentParam = new URL(request.url).searchParams.get("agent");
  const agentId = agentParam && z.string().uuid().safeParse(agentParam).success ? agentParam : undefined;
  const loaded = await ledgerExportLines(companyId, agentId);
  if (!loaded) return new Response("Company not found", { status: 404 });
  const { lines, name } = loaded;
  const format = new URL(request.url).searchParams.get("format");
  if (format === "pdf" || format === "png") {
    const { table } = await ledgerExportTable(companyId, agentId, loaded);
    if (format === "pdf") return new Response(new Uint8Array(await renderPdf(table, { title: "Maibook", footer: "" })), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"` } });
    return new Response(new Uint8Array(await renderPng(table)), { headers: { "content-type": "image/png", "content-disposition": `attachment; filename="${name}.png"` } });
  }
  const header = ["Date", "Account", "Type", "Reference", "Coins", "Rate", "Credit", "Debit", "Closing balance", "Remarks"];
  const rows = lines.map((line) => [dayStamp(line.entry.entryDate, line.entry.createdAt), line.entry.entryType === "SETTLEMENT" ? "Company" : (line.agent?.name ?? line.upline?.name ?? "Company"), line.entry.entryType.replaceAll("_", " "), line.entry.reference ?? "", whole(line.coins), line.rate.toString(), whole(line.credit), whole(line.debit), whole(line.closingBalance), line.entry.remarks ?? ""]);
  const body = `\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
  return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
}
