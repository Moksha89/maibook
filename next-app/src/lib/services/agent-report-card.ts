import "server-only";

import path from "node:path";
import PDFDocument from "pdfkit";
import sharp from "sharp";

import { whole } from "@/lib/format";
import { sendRowIndexes } from "@/lib/services/agent-report-send";
import type { ledgerExportLines, ledgerExportTable } from "@/lib/services/ledger-export";
import { ledgerCsvBytes } from "@/lib/services/ledger-export-file";
import { renderAgentLedgerPng } from "@/lib/services/report-render";

type Loaded = NonNullable<Awaited<ReturnType<typeof ledgerExportLines>>>;
type Table = Awaited<ReturnType<typeof ledgerExportTable>>["table"];

/**
 * The WhatsApp-only report card (never the download): entries-card look with colours, the agent's name as the only title
 * (no company name, no entry count), closing balance on the right, and only the rows WhatsApp sends include.
 */
export async function renderAgentSendCard(input: { agentName: string; balance: number; loaded: Loaded; table: Table; closings?: number[]; names?: ({ text: string; red: boolean } | null)[] }) {
  const { agentName, balance, loaded, table, closings, names } = input;
  return renderAgentLedgerPng({
    title: `${agentName} entries`,
    closingBalance: balance,
    closingLabel: balance.toLocaleString(undefined, { maximumFractionDigits: 0, signDisplay: "negative" }),
    columns: table.columns,
    rows: sendRowIndexes(loaded.lines.length).map((index) => {
      const line = loaded.lines[index];
      const closing = closings ? closings[index] : line.closingBalance;
      const name = names?.[index];
      return {
        cells: [table.rows[index][0], name?.text ?? table.rows[index][1], table.rows[index][2], whole(line.coins), Number(line.rate.toString()).toFixed(2), whole(line.credit), whole(line.debit), whole(closing)],
        debit: Number(line.debit) > 0,
        balance: Number(whole(closing)),
        ...(name?.red ? { nameRed: true } : {}),
      };
    }),
  });
}

/** The same card as a one-page PDF (the PNG placed on a page of its own size), so the PDF looks exactly like the image. */
export async function renderAgentSendCardPdf(card: Buffer) {
  const meta = await sharp(card).metadata();
  const width = (meta.width ?? 1500) * 0.75, height = (meta.height ?? 600) * 0.75;
  const font = path.join(process.cwd(), "node_modules", "next", "dist", "compiled", "@vercel", "og", "Geist-Regular.ttf");
  const doc = new PDFDocument({ size: [width, height], margin: 0, font });
  const chunks: Buffer[] = [];
  doc.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
  const done = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
  doc.image(card, 0, 0, { width, height });
  doc.end();
  return done;
}

/** CSV for WhatsApp: same columns as the download, only the lines WhatsApp sends include (newest first, like the card). */
export function renderAgentSendCsv(loaded: Loaded) {
  return ledgerCsvBytes(sendRowIndexes(loaded.lines.length).map((index) => loaded.lines[index]));
}
