import "server-only";

import PDFDocument from "pdfkit";
import sharp from "sharp";
import path from "node:path";

import type { ReportTable } from "@/lib/services/report-data";

export function escapeXml(value: string) { return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;"); }
export function reportFileName(title: string, extension: string) { return `${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")}.${extension}`; }

export async function renderPdf(table: ReportTable, brand: { title: string; footer: string }) {
  const regularFont = path.join(process.cwd(), "node_modules", "next", "dist", "compiled", "@vercel", "og", "Geist-Regular.ttf");
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 32, font: regularFont });
  doc.registerFont("Helvetica", regularFont);
  doc.registerFont("Helvetica-Bold", regularFont);
  const chunks: Buffer[] = [];
  doc.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  const pageWidth = doc.page.width - 64;
  const columnWidth = pageWidth / table.columns.length;
  const drawHeader = () => { const y = doc.y; doc.font("Helvetica-Bold").fontSize(7); table.columns.forEach((column, index) => doc.text(column, 32 + index * columnWidth, y, { width: columnWidth - 4, ellipsis: true })); doc.y = y + 12; doc.moveTo(32, doc.y).lineTo(doc.page.width - 32, doc.y).strokeColor("#c9952e").stroke(); doc.moveDown(0.4); };
  doc.fillColor("#a97819").font("Helvetica-Bold").fontSize(9).text(brand.title.toUpperCase()).moveDown(0.2);
  doc.fillColor("#10233f").font("Helvetica-Bold").fontSize(16).text(table.title);
  doc.fillColor("#52647a").font("Helvetica").fontSize(9).text(table.subtitle).moveDown(0.8);
  drawHeader();
  if (!table.rows.length) doc.fillColor("#52647a").font("Helvetica").fontSize(10).text("No entries for this period.", 32, doc.y + 6);
  for (const row of table.rows) { if (doc.y > doc.page.height - 48) { doc.addPage(); drawHeader(); } const y = doc.y; doc.fillColor("#1f2f43").font("Helvetica").fontSize(7); row.forEach((value, index) => doc.text(value, 32 + index * columnWidth, y, { width: columnWidth - 4, height: 20, ellipsis: true })); doc.y = y + 20; }
  if (brand.footer) { doc.moveDown(1).fillColor("#52647a").font("Helvetica").fontSize(8).text(brand.footer, 32, doc.y, { width: pageWidth }); }
  doc.end();
  return done;
}


export async function renderPng(table: ReportTable) {
  const width = 1500;
  const rows = table.rows.slice(0, 250);
  // The last column (remarks) is the widest; text wraps instead of being cut off.
  const weights = table.columns.map((name) => /remark/i.test(name) ? 3 : /^(type|account|source|shareholder|upline|agent)$/i.test(name) ? 1.6 : 1);
  const total = weights.reduce((a, b) => a + b, 0);
  const widths = weights.map((weight) => (width - 20) * weight / total);
  const offsets = widths.map((_, index) => 10 + widths.slice(0, index).reduce((a, b) => a + b, 0));
  const wrap = (value: string, columnWidth: number) => {
    const limit = Math.max(6, Math.floor((columnWidth - 16) / 7.6));
    const lines: string[] = [];
    for (const paragraph of String(value).split("\n")) {
      let line = "";
      for (const word of paragraph.split(/\s+/)) {
        if (!word) continue;
        if (word.length > limit) { if (line) { lines.push(line); line = ""; } for (let at = 0; at < word.length; at += limit) lines.push(word.slice(at, at + limit)); continue; }
        if ((line + " " + word).trim().length > limit) { lines.push(line); line = word; } else line = (line + " " + word).trim();
      }
      if (line) lines.push(line);
    }
    return lines.length ? lines : [""];
  };
  let y = 138;
  const body: string[] = [];
  for (const [rowIndex, row] of rows.entries()) {
    const cells = row.map((value, index) => wrap(value, widths[index] ?? 100));
    const lineCount = Math.max(...cells.map((cell) => cell.length));
    if (rowIndex % 2) body.push(`<rect x="0" y="${y - 14}" width="100%" height="${lineCount * 15 + 10}" fill="#f7f9fb"/>`);
    cells.forEach((lines, index) => lines.forEach((line, lineIndex) => body.push(`<text x="${offsets[index]}" y="${y + lineIndex * 15}">${escapeXml(line)}</text>`)));
    y += lineCount * 15 + 10;
  }
  if (!rows.length) { body.push(`<text x="10" y="${y}" font-size="14" fill="#52647a">No entries for this period.</text>`); y += 30; }
  if (table.rows.length > rows.length) { body.push(`<text x="10" y="${y}" fill="#52647a">${table.rows.length - rows.length} more rows are in the PDF or CSV export.</text>`); y += 24; }
  const height = y + 16;
  const header = table.columns.map((value, index) => `<text x="${offsets[index]}" y="100" font-weight="700">${escapeXml(value)}</text>`).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#fff"/><style>text{font-family:Arial,sans-serif;font-size:12px;fill:#1f2f43}</style><rect width="100%" height="6" fill="#c9952e"/><text x="10" y="34" font-size="20" font-weight="700" fill="#10233f">${escapeXml(table.title)}</text><text x="10" y="56" fill="#52647a">${escapeXml(table.subtitle)}</text><rect x="0" y="78" width="100%" height="34" fill="#fff4d7"/>${header}${body.join("")}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * PNG for the WhatsApp agent-entries report: the agent entries card as it looks on the company page (title on the left,
 * closing balance on the right, yellow header, pink debit / cream credit rows, red or blue balances) without the export
 * and WhatsApp icon buttons or the filter.
 */
/** Column layout of the entries card: relative widths (0 = the flexible remarks column), first right-aligned column, balance column. */
export interface LedgerCardLayout { fixed: number[]; rightFrom: number; balanceIndex: number }
const AGENT_LAYOUT: LedgerCardLayout = { fixed: [200, 170, 0, 110, 100, 120, 120, 130], rightFrom: 3, balanceIndex: 7 };
/** Partner books: Date, Company, ID, Remarks, Amount, Partner share, Balance. */
export const PARTNER_LAYOUT: LedgerCardLayout = { fixed: [200, 200, 150, 0, 150, 150, 160], rightFrom: 4, balanceIndex: 6 };

export interface AgentLedgerPngRow { cells: string[]; debit: boolean; balance: number; /** Name cell in red (an ID the agent no longer holds). */ nameRed?: boolean }
export async function renderAgentLedgerPng(input: { title: string; subtitle?: string; closingBalance: number; closingLabel: string; columns: string[]; rows: AgentLedgerPngRow[]; rowLimit?: number; layout?: LedgerCardLayout }) {
  const layout = input.layout ?? AGENT_LAYOUT;
  const RED = "#d92d20", BLUE = "#2563eb", INK = "#152235", MUTED = "#647386";
  const pad = 14, margin = 16;
  const width = 1500;
  const inner = width - margin * 2;
  // Date, Name, Remarks, Coins, Rate, Credit, Debit, Balance
  const fixed = layout.fixed;
  const remarksWidth = inner - fixed.reduce((a, b) => a + b, 0);
  const widths = fixed.map((value) => value || remarksWidth);
  const offsets = widths.map((_, index) => margin + widths.slice(0, index).reduce((a, b) => a + b, 0));
  const rightAligned = (index: number) => index >= layout.rightFrom;
  const wrap = (value: string, columnWidth: number) => {
    const limit = Math.max(6, Math.floor((columnWidth - pad * 2) / 7.4));
    const lines: string[] = [];
    for (const word of String(value).split(/\s+/)) {
      if (!word) continue;
      const last = lines.length - 1;
      if (word.length > limit) { for (let at = 0; at < word.length; at += limit) lines.push(word.slice(at, at + limit)); continue; }
      if (last >= 0 && (lines[last] + " " + word).length <= limit) lines[last] += " " + word; else lines.push(word);
    }
    return lines.length ? lines : [""];
  };
  const rows = input.rows.slice(0, input.rowLimit ?? 250);
  const mono = "Menlo, 'DejaVu Sans Mono', 'Courier New', monospace";
  const headerTop = margin;
  const headerHeight = input.subtitle ? 64 : 52;
  const pillY = headerTop + (headerHeight - 30) / 2;
  const theadTop = headerTop + headerHeight;
  const theadHeight = 34;
  let y = theadTop + theadHeight;
  const body: string[] = [];
  for (const row of rows) {
    const cells = row.cells.map((value, index) => wrap(value, widths[index] ?? 100));
    const lineCount = Math.max(...cells.map((cell) => cell.length));
    const rowHeight = lineCount * 16 + 18;
    body.push(`<rect x="${margin}" y="${y}" width="${inner}" height="${rowHeight}" fill="${row.debit ? "#f8d7da" : "#fff3cd"}"/>`);
    body.push(`<line x1="${margin}" y1="${y}" x2="${margin + inner}" y2="${y}" stroke="#ffffff" stroke-width="2"/>`);
    cells.forEach((lines, index) => lines.forEach((line, lineIndex) => {
      const numeric = rightAligned(index);
      const x = numeric ? offsets[index] + widths[index] - pad : offsets[index] + pad;
      const isBalance = index === layout.balanceIndex;
      const fill = isBalance ? (row.balance > 0 ? BLUE : row.balance < 0 ? RED : INK) : index === 1 && row.nameRed ? RED : INK;
      body.push(`<text x="${x}" y="${y + 22 + lineIndex * 16}"${numeric ? ` text-anchor="end" font-family="${mono}"` : ""}${isBalance ? ` font-weight="700"` : ""} fill="${fill}">${escapeXml(line)}</text>`);
    }));
    y += rowHeight;
  }
  if (!rows.length) { body.push(`<text x="${width / 2}" y="${y + 34}" text-anchor="middle" font-size="14" fill="${MUTED}">No ledger entries match this view.</text>`); y += 56; }
  if (input.rows.length > rows.length) { body.push(`<text x="${margin + pad}" y="${y + 24}" fill="${MUTED}">${input.rows.length - rows.length} more rows are in the PDF or CSV export.</text>`); y += 36; }
  const cardBottom = y + 6;
  const height = cardBottom + margin;
  const balanceColor = input.closingBalance > 0 ? BLUE : input.closingBalance < 0 ? RED : INK;
  const pillText = "Closing balance";
  const pillWidth = 40 + pillText.length * 7.4 + 12 + input.closingLabel.length * 9.6;
  const pillX = margin + inner - 14 - pillWidth;
  const head = input.columns.map((value, index) => {
    const numeric = rightAligned(index);
    return `<text x="${numeric ? offsets[index] + widths[index] - pad : offsets[index] + pad}" y="${theadTop + 22}"${numeric ? ` text-anchor="end"` : ""} font-weight="700" fill="${INK}">${escapeXml(value)}</text>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#eef1f5"/>
  <style>text{font-family:Arial,Helvetica,sans-serif;font-size:13px}</style>
  <rect x="${margin}" y="${headerTop}" width="${inner}" height="${cardBottom - headerTop}" rx="10" fill="#ffffff" stroke="#d5dbe6"/>
  <line x1="${margin}" y1="${theadTop}" x2="${margin + inner}" y2="${theadTop}" stroke="#e3e8ef"/>
  <text x="${margin + 16}" y="${headerTop + (input.subtitle ? 28 : 32)}" font-size="19" font-weight="700" fill="#0d1a2c">${escapeXml(input.title)}</text>${input.subtitle ? `<text x="${margin + 16}" y="${headerTop + 49}" font-size="12.5" fill="${MUTED}">${escapeXml(input.subtitle)}</text>` : ""}
  <rect x="${pillX}" y="${pillY}" width="${pillWidth}" height="30" rx="15" fill="#f7f8fa" stroke="#d5dbe6"/>
  <text x="${pillX + 20}" y="${pillY + 20}" fill="${MUTED}">${pillText}</text>
  <text x="${pillX + pillWidth - 20}" y="${pillY + 21}" text-anchor="end" font-family="${mono}" font-size="16" font-weight="700" fill="${balanceColor}">${escapeXml(input.closingLabel)}</text>
  <rect x="${margin}" y="${theadTop}" width="${inner}" height="${theadHeight}" fill="#ffeebb"/>${head}${body.join("")}</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/**
 * Multi-page PDF in the entries-card look (vector, so text stays selectable): title + subtitle on the left, the closing-balance
 * pill on the right, yellow column header repeated on every page, pink debit / cream credit rows, red/blue balances.
 */
export async function renderAgentLedgerPdf(input: { title: string; subtitle?: string; closingBalance: number; closingLabel: string; columns: string[]; rows: AgentLedgerPngRow[]; layout?: LedgerCardLayout }) {
  const layout = input.layout ?? AGENT_LAYOUT;
  const RED = "#d92d20", BLUE = "#2563eb", INK = "#152235", MUTED = "#647386";
  const regularFont = path.join(process.cwd(), "node_modules", "next", "dist", "compiled", "@vercel", "og", "Geist-Regular.ttf");
  const doc = new PDFDocument({ size: "A4", layout: "landscape", margin: 0, font: regularFont });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  const margin = 24, pad = 5, fontSize = 7.5, headerHeight = input.subtitle ? 44 : 36, theadHeight = 20;
  const inner = doc.page.width - margin * 2;
  // Date, Name, Remarks, Coins, Rate, Credit, Debit, Balance: same proportions as the PNG card.
  const fixed = layout.fixed.map((value) => value * inner / 1468);
  const widths = fixed.map((value) => value || inner - fixed.reduce((a, b) => a + b, 0));
  const offsets = widths.map((_, index) => margin + widths.slice(0, index).reduce((a, b) => a + b, 0));
  const balanceColor = input.closingBalance > 0 ? BLUE : input.closingBalance < 0 ? RED : INK;
  const bottom = doc.page.height - margin;
  let y = margin;
  const drawTop = () => {
    y = margin;
    doc.fillColor("#0d1a2c").fontSize(14).text(input.title, margin + 8, y + 6, { width: inner * 0.6, lineBreak: false, ellipsis: true });
    if (input.subtitle) doc.fillColor(MUTED).fontSize(8.5).text(input.subtitle, margin + 8, y + 25, { width: inner * 0.6, lineBreak: false, ellipsis: true });
    doc.fontSize(10);
    const labelWidth = doc.widthOfString("Closing balance"), valueWidth = doc.widthOfString(input.closingLabel);
    const pillWidth = 24 + labelWidth + 12 + valueWidth, pillX = margin + inner - 4 - pillWidth, pillY = y + (headerHeight - 22) / 2;
    doc.roundedRect(pillX, pillY, pillWidth, 22, 11).lineWidth(0.6).fillAndStroke("#f7f8fa", "#d5dbe6");
    doc.fillColor(MUTED).fontSize(8.5).text("Closing balance", pillX + 12, pillY + 7, { lineBreak: false });
    doc.fillColor(balanceColor).fontSize(10).text(input.closingLabel, pillX + pillWidth - 12 - valueWidth, pillY + 6, { lineBreak: false });
    y += headerHeight;
    doc.rect(margin, y, inner, theadHeight).fill("#ffeebb");
    doc.fillColor(INK).fontSize(8);
    input.columns.forEach((column, index) => doc.text(column, offsets[index] + pad, y + 6, { width: widths[index] - pad * 2, align: index >= layout.rightFrom ? "right" : "left", lineBreak: false }));
    y += theadHeight;
  };
  drawTop();
  if (!input.rows.length) doc.fillColor(MUTED).fontSize(10).text("No ledger entries match this view.", margin, y + 14, { width: inner, align: "center" });
  for (const row of input.rows) {
    doc.fontSize(fontSize);
    const heights = row.cells.map((value, index) => doc.heightOfString(String(value), { width: widths[index] - pad * 2 }));
    const rowHeight = Math.max(...heights) + pad * 2;
    if (y + rowHeight > bottom) { doc.addPage(); drawTop(); }
    doc.rect(margin, y, inner, rowHeight).fill(row.debit ? "#f8d7da" : "#fff3cd");
    doc.moveTo(margin, y).lineTo(margin + inner, y).lineWidth(1).strokeColor("#ffffff").stroke();
    row.cells.forEach((value, index) => {
      const isBalance = index === layout.balanceIndex;
      doc.fillColor(isBalance ? (row.balance > 0 ? BLUE : row.balance < 0 ? RED : INK) : INK).fontSize(fontSize).text(String(value), offsets[index] + pad, y + pad, { width: widths[index] - pad * 2, align: index >= layout.rightFrom ? "right" : "left" });
    });
    y += rowHeight;
  }
  doc.end();
  return done;
}
