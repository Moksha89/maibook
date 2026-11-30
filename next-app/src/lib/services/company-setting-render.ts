import "server-only";

import PDFDocument from "pdfkit";
import sharp from "sharp";
import path from "node:path";

import { SETTING_COLORS as C, SETTING_UNASSIGNED_RED, settingAmount, settingReportSvg, type SettingBalance, type SettingReport } from "@/lib/services/company-setting-report";

export async function renderSettingPng(report: SettingReport) {
  return sharp(Buffer.from(settingReportSvg(report))).png().toBuffer();
}

/** A4 portrait like the sample: title, date, two bordered tables (positives left, negatives right), then the settlement rows. */
export async function renderSettingPdf(report: SettingReport) {
  const regularFont = path.join(process.cwd(), "node_modules", "next", "dist", "compiled", "@vercel", "og", "Geist-Regular.ttf");
  const doc = new PDFDocument({ size: "A4", margin: 40, font: regularFont });
  doc.registerFont("Helvetica", regularFont);
  doc.registerFont("Helvetica-Bold", regularFont);
  const chunks: Buffer[] = [];
  doc.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });

  const margin = 40, gap = 14, rowH = 18;
  const pageW = doc.page.width, bottomLimit = doc.page.height - 50;
  const tableW = (pageW - margin * 2 - gap) / 2;
  const nameW = tableW * 0.6, balW = tableW - nameW;
  // Only a regular TTF ships with the app, so bold is drawn as fill + thin stroke.
  const bold = (color: string, weight = 0.35) => { doc.strokeColor(color).lineWidth(weight); return { fill: true, stroke: true }; };
  const cell = (x: number, y: number, w: number, text: string, fill: string, color: string = C.text, h = rowH, size = 9, strong = false) => {
    doc.lineWidth(0.8).rect(x, y, w, h).fillAndStroke(fill, C.border);
    const style = strong ? bold(color) : {};
    doc.fillColor(color).font("Helvetica").fontSize(size).text(text, x + 3, y + (h - size) / 2 - 1, { width: w - 6, height: size + 2, align: "center", lineBreak: false, ellipsis: true, ...style });
    doc.lineWidth(0.8);
  };

  doc.lineWidth(0.8);
  doc.fillColor(C.title).font("Helvetica").fontSize(18).text(report.title, margin, 50, bold(C.title, 0.6));
  doc.fillColor(C.title).fontSize(10).text(`Date: ${report.date}`, margin, 88, { width: pageW - margin * 2, align: "right", ...bold(C.title) });

  const { left, right, leftTotal, rightTotal } = report.sides;
  const leftItems: (SettingBalance | "total")[] = [...left, "total"];
  const rightItems: (SettingBalance | "total")[] = [...right, "total"];
  const header = (y: number) => {
    cell(margin, y, nameW, "Partner Name", C.header, C.text, rowH, 9, true); cell(margin + nameW, y, balW, "Total Balance", C.header, C.text, rowH, 9, true);
    const rx = margin + tableW + gap;
    cell(rx, y, nameW, "Partner Name", C.header, C.text, rowH, 9, true); cell(rx + nameW, y, balW, "Total Balance", C.header, C.text, rowH, 9, true);
    return y + rowH;
  };
  const side = (x: number, item: SettingBalance | "total" | undefined, y: number, rowFill: string, totalFill: string, totalText: string, total: number) => {
    if (!item) return;
    if (item === "total") { cell(x, y, nameW, "Total", totalFill, totalText); cell(x + nameW, y, balW, settingAmount(total), totalFill, totalText); return; }
    cell(x, y, nameW, item.name, rowFill); cell(x + nameW, y, balW, settingAmount(item.balance), rowFill);
  };
  let y = header(110);
  for (let index = 0; index < Math.max(leftItems.length, rightItems.length); index += 1) {
    if (y + rowH > bottomLimit) { doc.addPage(); y = header(50); }
    side(margin, leftItems[index], y, C.positiveRow, C.positiveTotal, C.positiveTotalText, leftTotal);
    side(margin + tableW + gap, rightItems[index], y, C.negativeRow, C.negativeTotal, C.negativeTotalText, rightTotal);
    y += rowH;
  }

  const { columns, rows, rich } = report.settlements;
  // A styled cell (Self "Agent [ID]"): border/fill as usual, then the parts drawn side by side, centred, the unassigned ID in red.
  const richCell = (x: number, y: number, w: number, parts: { text: string; red?: boolean }[], h: number, size: number) => {
    doc.lineWidth(0.8).rect(x, y, w, h).fillAndStroke("#ffffff", C.border);
    doc.font("Helvetica").fontSize(size);
    const total = parts.reduce((sum, part) => sum + doc.widthOfString(part.text), 0);
    let px = Math.max(x + 3, x + (w - total) / 2);
    for (const part of parts) {
      const room = x + w - 3 - px;
      if (room <= 0) break;
      doc.fillColor(part.red ? SETTING_UNASSIGNED_RED : C.text).text(part.text, px, y + (h - size) / 2 - 1, { width: room, height: size + 2, lineBreak: false, ellipsis: true });
      px += doc.widthOfString(part.text);
    }
  };
  if (rows.length) {
    doc.addPage({ size: "A4", layout: "landscape", margin: 32 });
    const width = doc.page.width - 64, limit = doc.page.height - 40;
    const weights = columns.map((name) => /^agents$/i.test(name) ? 3 : /remark/i.test(name) ? 2.2 : /date/i.test(name) ? 1.6 : /^id$/i.test(name) ? 1.5 : /\[id\]/i.test(name) ? 2.4 : /company/i.test(name) ? 1.3 : 1);
    const sum = weights.reduce((a, b) => a + b, 0);
    const widths = weights.map((w) => width * w / sum);
    const offsets = widths.map((_, i) => 32 + widths.slice(0, i).reduce((a, b) => a + b, 0));
    const head = (top: number) => { columns.forEach((name, i) => cell(offsets[i], top, widths[i], name, C.header, C.text, 16, 8, true)); return top + 16; };
    doc.fillColor(C.title).font("Helvetica").fontSize(13).text(`${report.title} · Settlements`, 32, 32, bold(C.title, 0.5));
    let top = head(56);
    for (const [rowIndex, row] of rows.entries()) {
      if (top + 16 > limit) { doc.addPage({ size: "A4", layout: "landscape", margin: 32 }); top = head(32); }
      const styled = rich?.[rowIndex];
      row.forEach((value, i) => styled && styled.index === i ? richCell(offsets[i], top, widths[i], styled.parts, 16, 7.5) : cell(offsets[i], top, widths[i], value, "#ffffff", C.text, 16, 7.5));
      top += 16;
    }
  }
  doc.end();
  return done;
}
