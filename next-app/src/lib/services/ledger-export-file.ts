import "server-only";

import { csvCell } from "@/lib/csv";
import { whole, dayStamp } from "@/lib/format";
import { ledgerExportLines, ledgerExportTable } from "@/lib/services/ledger-export";
import { renderAgentLedgerPdf, renderAgentLedgerPng } from "@/lib/services/report-render";

export type LedgerExportFormat = "csv" | "pdf" | "png";
export const LEDGER_EXPORT_TYPES: Record<LedgerExportFormat, string> = { csv: "text/csv; charset=utf-8", pdf: "application/pdf", png: "image/png" };

/**
 * The exact file the ledger export icons download (full report, every row), shared with the "Send to WhatsApp" choice so
 * both always produce identical bytes.
 */
export async function buildLedgerExportFile(companyId: string, agentId: string | undefined, format: LedgerExportFormat, loadedIn?: NonNullable<Awaited<ReturnType<typeof ledgerExportLines>>>) {
  const loaded = loadedIn ?? await ledgerExportLines(companyId, agentId);
  if (!loaded) return null;
  const { lines, name } = loaded;
  let bytes: Uint8Array;
  if (format === "pdf" || format === "png") {
    // Downloads: the entries-card look (colours) with the company name and entry count, every row (PNG keeps its 250-row cap), oldest first.
    const { table, balance, fmt } = await ledgerExportTable(companyId, agentId, loaded);
    const card = {
      title: table.title,
      subtitle: `${loaded.company.name} · ${table.rows.length} entries`,
      closingBalance: balance,
      closingLabel: fmt(balance),
      columns: table.columns,
      rows: lines.map((line, index) => ({ cells: table.rows[index], debit: Number(line.debit) > 0, balance: Number(whole(line.closingBalance)) })),
    };
    bytes = format === "pdf" ? new Uint8Array(await renderAgentLedgerPdf(card)) : new Uint8Array(await renderAgentLedgerPng(card));
  } else {
    bytes = ledgerCsvBytes(lines);
  }
  return { bytes, filename: `${name}.${format}`, contentType: LEDGER_EXPORT_TYPES[format], loaded };
}

type ExportLine = NonNullable<Awaited<ReturnType<typeof ledgerExportLines>>>["lines"][number];

/** The CSV the download icon gives (BOM, quoted cells, every line passed in). Also used for the WhatsApp copy with only page 1's lines. */
export function ledgerCsvBytes(lines: ExportLine[]) {
  const header = ["Date", "Account", "Type", "Reference", "Coins", "Rate", "Credit", "Debit", "Closing balance", "Remarks"];
  const rows = lines.map((line) => [dayStamp(line.entry.entryDate, line.entry.createdAt), line.entry.entryType === "SETTLEMENT" ? "Company" : (line.agent?.name ?? line.upline?.name ?? "Company"), line.entry.entryType.replaceAll("_", " "), line.entry.reference ?? "", whole(line.coins), line.rate.toString(), whole(line.credit), whole(line.debit), whole(line.closingBalance), line.entry.remarks ?? ""]);
  return new TextEncoder().encode(`\uFEFF${[header, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n")}`);
}
