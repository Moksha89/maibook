/** True for a posted settlement, including when the enum is compared as a string. */
export function isSettlementEntry(entryType?: string | null, sourceEntity?: string | null) {
  return String(entryType ?? "").toUpperCase() === "SETTLEMENT" || sourceEntity === "Settlement";
}

/**
 * Name column on a company or agent ledger row.
 * Transfers show the other agent. Settlements always show the literal word
 * "Company", never the company name and never an agent or co-agent.
 */
export function ledgerCounterpartyName(
  line: { id: string; agentId?: string | null },
  siblings: { id: string; agentId?: string | null; agent?: { name: string } | null }[],
  entryType?: string,
  companyName?: string,
  sourceEntity?: string | null,
) {
  if (isSettlementEntry(entryType, sourceEntity)) return "Company";
  const names = [
    ...new Set(
      siblings
        .filter((other) => other.id !== line.id && other.agentId !== line.agentId)
        .map((other) => other.agent?.name || "Company"),
    ),
  ];
  return names.join(", ") || "Company";
}
