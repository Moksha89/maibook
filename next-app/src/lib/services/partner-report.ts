import { csvCell } from "@/lib/csv";
import { dayStamp, whole } from "@/lib/format";
import { PAGE_SIZE } from "@/lib/paging";
import { agentReportShortCaption } from "@/lib/services/agent-report-caption";
import { WHATSAPP_SEND_FIRST_PAGE_ONLY } from "@/lib/services/agent-report-send";

/**
 * Partner (owner / business partner) report files: the same entries-card look as the agent reports, with the partner page's columns.
 * Pure (no DB, no rendering) so it is unit-tested; the PNG/PDF bytes come from report-render.ts with PARTNER_LAYOUT.
 */
export const PARTNER_COLUMNS = ["Date", "Company", "ID", "Remarks", "Amount", "Partner share", "Balance"] as const;

export interface PartnerReportRow { date: Date; createdAt: Date; companyName: string; idValue: string; remarks: string; amount: number; ownerShare: number; balance: number }

const money = (value: number) => Number(whole(value)).toLocaleString("en-IN");

/** Card rows (newest first, as the page shows them). Pink when the partner share is negative, like the page. */
export function partnerCardRows(rows: PartnerReportRow[]) {
  return rows.map((row) => ({
    cells: [dayStamp(row.date, row.createdAt), row.companyName || "-", row.idValue || "-", row.remarks || "-", money(row.amount), money(row.ownerShare), money(row.balance)],
    debit: row.ownerShare < 0,
    balance: Number(whole(row.balance)),
  }));
}

/** Rows a WhatsApp send includes: the entries card's page 1 (newest 20), the same switch as the agent sends. Downloads keep every row. */
export function partnerSendRows<T>(rowsNewestFirst: T[], firstPageOnly: boolean = WHATSAPP_SEND_FIRST_PAGE_ONLY) {
  return firstPageOnly ? rowsNewestFirst.slice(0, PAGE_SIZE) : rowsNewestFirst;
}

/** Plain CSV (no colours), same columns as the page; formula-safe cells. */
export function partnerCsv(rows: PartnerReportRow[]) {
  const body = rows.map((row) => [dayStamp(row.date, row.createdAt), row.companyName || "-", row.idValue || "-", row.remarks || "", whole(row.amount), whole(row.ownerShare), whole(row.balance)]);
  return new TextEncoder().encode(`\uFEFF${[[...PARTNER_COLUMNS], ...body].map((row) => row.map((cell) => csvCell(String(cell))).join(",")).join("\r\n")}`);
}

/** WhatsApp caption: bold partner name, blank line, bold balance line ("You'll receive N" / "you have to pay N" / "Balance 0"). */
export function partnerCaption(name: string, balance: number) {
  return agentReportShortCaption({ agentName: name, balance });
}

export function balanceLabel(balance: number) {
  return balance.toLocaleString(undefined, { maximumFractionDigits: 0, signDisplay: "negative" });
}
