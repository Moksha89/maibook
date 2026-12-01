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
