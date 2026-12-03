import { z } from "zod";
import { money, pastOrToday } from "./common";

export const settlementSchema = z.object({
  companyId: z.string().uuid(),
  identifierId: z.string().uuid(),
  uplineId: z.preprocess((value) => value === "" ? undefined : value, z.string().uuid().optional()),
  amount: money("Amount", { nonZero: true }),
  settlementDate: pastOrToday("Settlement date"),
  remarks: z.string().trim().max(500).transform((value) => value.toUpperCase()).optional(),
  idempotencyKey: z.string().uuid(),
});

export type SettlementInput = z.infer<typeof settlementSchema>;

export function parseSettlementRows(rows: unknown): { ok: true; data: SettlementInput[] } | { ok: false; message: string; fieldErrors: Record<string, string[]> } {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { ok: false, message: "Enter at least one amount.", fieldErrors: {} };
  }
  const fieldErrors: Record<string, string[]> = {};
  const data: SettlementInput[] = [];
  rows.forEach((row, index) => {
    const parsed = settlementSchema.safeParse(row);
    const identifierId = typeof row === "object" && row && "identifierId" in row && typeof (row as { identifierId: unknown }).identifierId === "string"
      ? (row as { identifierId: string }).identifierId
      : `row-${index}`;
    if (!parsed.success) fieldErrors[identifierId] = [parsed.error.issues[0]?.message ?? "This settlement is invalid."];
    else data.push(parsed.data);
  });
  if (Object.keys(fieldErrors).length) {
    return { ok: false, message: "Fix the highlighted amounts. Nothing was saved.", fieldErrors };
  }
  return { ok: true, data };
}
