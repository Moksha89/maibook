import { dayStamp, whole } from "@/lib/format";

const money = (value: unknown) => Number(whole(value)).toLocaleString("en-IN");
const day = (value: Date) => dayStamp(value);

/** Short WhatsApp summary of an agent's entries: name, company, entry count and period, totals and closing balance (whole numbers). */
export function agentReportCaption(input: { agentName: string; companyName: string; lines: { credit: unknown; debit: unknown; entry: { entryDate: Date } }[]; balance: unknown }) {
  const { lines } = input;
  const credit = lines.reduce((sum, line) => sum + Number(String(line.credit ?? 0)), 0);
  const debit = lines.reduce((sum, line) => sum + Number(String(line.debit ?? 0)), 0);
  const period = lines.length ? ` (${day(lines[0].entry.entryDate)} – ${day(lines[lines.length - 1].entry.entryDate)})` : "";
  return [
    `*${input.agentName}* · ${input.companyName}`,
    `Entries: ${lines.length}${period}`,
    `Credit: ${money(credit)} · Debit: ${money(debit)}`,
    `Closing balance: *${money(input.balance)}*`,
  ].join("\n");
}

/**
 * Caption for the "text + image" WhatsApp send, one WhatsApp-bold item per paragraph (blank line between): agent name, the agent's assigned IDs on this
 * company and the closing balance with its direction (the PNG carries the full detail; no company name, no credit/debit lines).
 * Balance sign follows the dashboard: negative = we owe the agent (\"You'll receive\"), positive = the agent owes us (\"you have to pay\").
 */
const bold = (text: string) => `*${text.replaceAll("*", "").trim()}*`;
export function agentReportShortCaption(input: { agentName: string; ids?: string[]; balance: unknown; /** One ID's report: the line reads "ID: X" instead of "IDs: X". */ singleId?: boolean }) {
  const base = input.agentName.replaceAll("*", "").trim();
  const name = base; // the agent's name exactly as stored (nothing appended)
  const amount = Number(whole(input.balance));
  const direction = amount < 0 ? `You'll receive ${Math.abs(amount).toLocaleString("en-IN")}` : amount > 0 ? `you have to pay ${amount.toLocaleString("en-IN")}` : "Balance 0";
  const ids = (input.ids ?? []).map((id) => id.replaceAll("*", "").trim()).filter(Boolean);
  return [bold(name), ids.length ? bold(`${input.singleId && ids.length === 1 ? "ID" : "IDs"}: ${ids.join(", ")}`) : null, bold(direction)].filter(Boolean).join("\n\n"); // a blank line between name, IDs and balance
}
