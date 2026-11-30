import type { Metadata } from "next";
import Link from "next/link";
import { SmartFilter } from "@/components/ui/smart-filter";

import { PageHeader } from "@/components/ui/page-header";
import { accessibleCompanyIds, hasPermission, requirePermission } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { auditWhere, type AuditFilters } from "@/lib/services/audit-query";
import { LinkButton } from "@/components/ui/button";
import { stamp } from "@/lib/format";

export const metadata: Metadata = { title: "Audit log" };

const PAGE_SIZE = 100;

export default async function AuditPage({ searchParams }: { searchParams: Promise<AuditFilters & { page?: string }> }) {
  await requirePermission("audit.read");
  const query = await searchParams;
  const companyIds = await accessibleCompanyIds();
  const where = auditWhere(query, companyIds);
  const canExport = await hasPermission("audit.export");
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);
  const [logs, total, users, companies, entities] = await Promise.all([
    db.auditLog.findMany({ where, include: { actor: { select: { displayName: true, username: true } }, company: { select: { name: true } } }, orderBy: { createdAt: "desc" }, skip: (page - 1) * PAGE_SIZE, take: PAGE_SIZE }),
    db.auditLog.count({ where }),
    companyIds === null ? db.user.findMany({ where: { deletedAt: null }, select: { id: true, displayName: true }, orderBy: { displayName: "asc" } }) : db.user.findMany({ where: { deletedAt: null, companyAccess: { some: { companyId: { in: companyIds } } } }, select: { id: true, displayName: true }, orderBy: { displayName: "asc" } }),
    db.company.findMany({ where: { deletedAt: null, ...(companyIds === null ? {} : { id: { in: companyIds } }) }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    // Loose index scan: one index probe per distinct value instead of reading every audit row.
    db.$queryRaw<{ entityType: string }[]>`WITH RECURSIVE t AS (SELECT min(entity_type) AS v FROM audit_logs UNION ALL SELECT (SELECT min(entity_type) FROM audit_logs WHERE entity_type > t.v) FROM t WHERE t.v IS NOT NULL) SELECT v AS "entityType" FROM t WHERE v IS NOT NULL ORDER BY v`,
  ]);
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const { page: _page, ...filters } = query; void _page;
  const qs = (extra: Record<string, string>) => new URLSearchParams(Object.entries({ ...filters, ...extra }).filter(([, value]) => value) as [string, string][]).toString();
  const filterValues = Object.fromEntries(Object.entries(filters).filter(([, value]) => typeof value === "string" && value)) as Record<string, string>;
  return <><PageHeader title="Audit log" actions={<><SmartFilter values={filterValues} fields={[{ name: "q", label: "Search", type: "search", section: "Search", placeholder: "Actor, entity or request ID" }, { name: "user", label: "User", type: "select", section: "Who", options: users.map((user) => ({ value: user.id, label: user.displayName })) }, { name: "company", label: "Company", type: "select", section: "Who", options: companies.map((company) => ({ value: company.id, label: company.name })) }, { name: "action", label: "Action contains", type: "text", section: "What" }, { name: "entity", label: "Record type", type: "select", section: "What", options: entities.map((entity) => ({ value: entity.entityType, label: entity.entityType })) }, { name: "from", label: "From", type: "date", section: "When" }, { name: "to", label: "To", type: "date", section: "When" }]} />{canExport ? <LinkButton href={`/api/audit/export?${qs({})}`} variant="secondary">Export CSV</LinkButton> : null}</>} /><section className="overflow-hidden rounded-lg border bg-white"><div className="overflow-x-auto"><table data-nofilter className="w-full min-w-[560px] md:min-w-[1100px] text-left text-xs"><thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-2 py-1.5 sm:px-3 sm:py-2">Time</th><th className="px-2 py-1.5 sm:px-3 sm:py-2">Actor</th><th className="px-2 py-1.5 sm:px-3 sm:py-2">Action</th><th className="px-2 py-1.5 sm:px-3 sm:py-2">Company</th><th className="px-2 py-1.5 sm:px-3 sm:py-2">Entity</th><th className="hidden md:table-cell px-2 py-1.5 sm:px-3 sm:py-2">Request ID</th><th className="hidden md:table-cell px-2 py-1.5 sm:px-3 sm:py-2">IP</th></tr></thead><tbody>{logs.map((log) => <tr key={log.id} className="border-t hover:bg-[#fafbfc]"><td className="whitespace-nowrap px-2 py-1.5 sm:px-3 sm:py-2">{stamp(log.createdAt)}</td><td className="px-2 py-1.5 sm:px-3 sm:py-2">{log.actor?.displayName || "System"}<div className="text-[10px] text-[#647386]">{log.actor?.username}</div></td><td className="px-2 py-1.5 sm:px-3 sm:py-2 font-mono text-[11px] font-semibold">{log.action}</td><td className="px-2 py-1.5 sm:px-3 sm:py-2">{log.company?.name || "-"}</td><td className="px-2 py-1.5 sm:px-3 sm:py-2">{log.entityType}{log.entityId ? <div className="font-mono text-[10px] text-[#647386]">{log.entityId}</div> : null}</td><td className="hidden md:table-cell px-2 py-1.5 sm:px-3 sm:py-2 font-mono text-[10px]">{log.requestId}</td><td className="hidden md:table-cell px-2 py-1.5 sm:px-3 sm:py-2 font-mono text-[10px]">{log.ipAddress || "-"}</td></tr>)}</tbody></table></div>{!logs.length ? <p className="px-3 py-8 text-center text-xs text-[#647386]">No audit records match the filters.</p> : null}</section><div className="mt-3 flex items-center justify-between text-xs text-[#647386]"><span>{total} record{total === 1 ? "" : "s"} · page {page} of {pages}</span><span className="flex gap-2">{page > 1 ? <Link prefetch={false} className="rounded-md border bg-white px-3 py-1.5 font-semibold text-[#10233f]" href={`/audit?${qs({ page: String(page - 1) })}`}>Previous</Link> : null}{page < pages ? <Link prefetch={false} className="rounded-md border bg-white px-3 py-1.5 font-semibold text-[#10233f]" href={`/audit?${qs({ page: String(page + 1) })}`}>Next</Link> : null}</span></div></>;
}
