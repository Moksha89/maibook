/** "<Company> Settling Report": everyone's balance in a company, positives on the left, negatives on the right (sample layout). Pure helpers, no DB. */

import { csvCell } from "@/lib/csv";

export type SettingBalance = { name: string; balance: number };
export type SettingSides = { left: SettingBalance[]; right: SettingBalance[]; leftTotal: number; rightTotal: number };
export type SettingReport = { title: string; date: string; sides: SettingSides; settlements: { columns: string[]; rows: string[][] } };

/** Self company settling report "Agent [ID]" cell: the agent who owned the entry (the settlement's stored agent) with the ID in brackets, e.g. "PV [BST77701]". */
export function selfAgentIdCell(agentName: string, identifierName: string) {
  return `${agentName} [${identifierName}]`;
}

/** Colours read from the user's sample PDF (rows, borders, title); total rows per the user: dark violet (left), light red (right). */
export const SETTING_COLORS = {
  title: "#4a4a4a",
  border: "#000000",
  text: "#000000",
  header: "#ffffff",
  positiveRow: "#f2d1f8",
  negativeRow: "#ffe0b3",
  positiveTotal: "#4b1d7a",
  positiveTotalText: "#ffffff",
  negativeTotal: "#f7b2b2",
  negativeTotalText: "#000000",
} as const;

const wholeNumber = (value: number) => Math.sign(value) * Math.round(Math.abs(value)) || 0;

/** Whole-number balances, zero balances dropped, each side sorted by name (case-insensitive), with totals. */
export function settingBalanceSides(entries: SettingBalance[]): SettingSides {
  const rows = entries.map((entry) => ({ name: entry.name, balance: wholeNumber(entry.balance) })).filter((entry) => entry.balance !== 0);
  const byName = (a: SettingBalance, b: SettingBalance) => a.name.localeCompare(b.name, "en", { sensitivity: "base" });
  const left = rows.filter((row) => row.balance > 0).sort(byName);
  const right = rows.filter((row) => row.balance < 0).sort(byName);
  return { left, right, leftTotal: left.reduce((sum, row) => sum + row.balance, 0), rightTotal: right.reduce((sum, row) => sum + row.balance, 0) };
}

/** Plain digits like the sample ("15920741", "-66320"). */
export const settingAmount = (value: number) => String(wholeNumber(value));

/** Date as in the sample: YYYY-MM-DD (India time). */
export function settingDate(at = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** CSV: the same two-sided columns, totals, then the settlement rows. */
export function settingReportCsv(report: SettingReport) {
  const { left, right, leftTotal, rightTotal } = report.sides;
  const lines: string[][] = [[report.title], [`Date: ${report.date}`], [], ["Partner Name", "Total Balance", "Partner Name", "Total Balance"]];
  const leftRows = [...left.map((row) => [row.name, settingAmount(row.balance)]), ["Total", settingAmount(leftTotal)]];
  const rightRows = [...right.map((row) => [row.name, settingAmount(row.balance)]), ["Total", settingAmount(rightTotal)]];
  for (let index = 0; index < Math.max(leftRows.length, rightRows.length); index += 1) lines.push([...(leftRows[index] ?? ["", ""]), ...(rightRows[index] ?? ["", ""])]);
  if (report.settlements.rows.length) lines.push([], ["Settlements"], report.settlements.columns, ...report.settlements.rows);
  return `\uFEFF${lines.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
}

const xml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** SVG of the first page (title, date, two bordered tables with centred text) — rendered to PNG. */
export function settingReportSvg(report: SettingReport) {
  const c = SETTING_COLORS;
  const width = 1000, margin = 70, gap = 24, rowH = 34;
  const tableW = (width - margin * 2 - gap) / 2;
  const nameW = tableW * 0.6, balW = tableW - nameW;
  const top = 120;
  const parts: string[] = [];
  const cell = (x: number, y: number, w: number, text: string, fill: string, color: string = c.text, bold = false) => {
    parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${rowH}" fill="${fill}" stroke="${c.border}" stroke-width="1.5"/>`);
    parts.push(`<text x="${x + w / 2}" y="${y + rowH / 2 + 6}" text-anchor="middle" fill="${color}"${bold ? ' font-weight="700"' : ""}>${xml(text)}</text>`);
  };
  const table = (x: number, rows: SettingBalance[], total: number, rowFill: string, totalFill: string, totalText: string) => {
    cell(x, top, nameW, "Partner Name", c.header, c.text, true);
    cell(x + nameW, top, balW, "Total Balance", c.header, c.text, true);
    rows.forEach((row, index) => { const y = top + rowH * (index + 1); cell(x, y, nameW, row.name, rowFill); cell(x + nameW, y, balW, settingAmount(row.balance), rowFill); });
    const y = top + rowH * (rows.length + 1);
    cell(x, y, nameW, "Total", totalFill, totalText); cell(x + nameW, y, balW, settingAmount(total), totalFill, totalText);
    return y + rowH;
  };
  const bottom = Math.max(
    table(margin, report.sides.left, report.sides.leftTotal, c.positiveRow, c.positiveTotal, c.positiveTotalText),
    table(margin + tableW + gap, report.sides.right, report.sides.rightTotal, c.negativeRow, c.negativeTotal, c.negativeTotalText),
  );
  const height = bottom + 40;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/><style>text{font-family:Arial,Helvetica,sans-serif;font-size:17px}</style><text x="${margin}" y="62" style="font-size:30px" font-weight="700" fill="${c.title}">${xml(report.title)}</text><text x="${width - margin}" y="104" text-anchor="end" font-weight="700" fill="${c.title}">Date: ${xml(report.date)}</text>${parts.join("")}</svg>`;
}
