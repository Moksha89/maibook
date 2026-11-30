/** Ledger/upline description for a settlement: the user's remark if given, otherwise exactly "Settlement <ID name>" (same for single and multi-agent IDs). */
export function settlementRemark(remarks: string | null | undefined, identifierValue: string) {
  const text = (remarks ?? "").trim();
  return text || `Settlement ${identifierValue}`;
}
