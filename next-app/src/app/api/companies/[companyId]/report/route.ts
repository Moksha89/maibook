import { z } from "zod";

import { requireCompanyCapability, requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { loadCompanySettingReport } from "@/lib/services/company-setting-data";
import { renderSettingPdf, renderSettingPng } from "@/lib/services/company-setting-render";
import { settingReportCsv } from "@/lib/services/company-setting-report";

const fileSafe = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") || "company";

/** Company overall ("Settling") report: `?format=pdf|png|csv`. */
export async function GET(request: Request, { params }: { params: Promise<{ companyId: string }> }) {
  await requirePermission("companies.read");
  const { companyId } = await params;
  if (!z.string().uuid().safeParse(companyId).success) return new Response("Company not found", { status: 404 });
  await requireCompanyCapability(companyId, "reports_view");
  const format = new URL(request.url).searchParams.get("format") ?? "pdf";
  if (!["pdf", "png", "csv"].includes(format)) return new Response("Unknown format", { status: 400 });
  const company = await db.company.findFirst({ where: { id: companyId, deletedAt: null }, select: { name: true, companyType: true } });
  if (!company) return new Response("Company not found", { status: 404 });

  const report = await loadCompanySettingReport(companyId, company);
  const name = fileSafe(`${company.name}-settling-report-${report.date}`);
  if (format === "csv") return new Response(settingReportCsv(report), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"`, "cache-control": "private, no-store" } });
  if (format === "png") return new Response(new Uint8Array(await renderSettingPng(report)), { headers: { "content-type": "image/png", "content-disposition": `attachment; filename="${name}.png"`, "cache-control": "private, no-store" } });
  return new Response(new Uint8Array(await renderSettingPdf(report)), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${name}.pdf"`, "cache-control": "private, no-store" } });
}
