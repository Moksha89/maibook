/**
 * Name column on an agent's company ledger.
 * Transfers show the other agent. Settlements show only the company, never a co-agent on the same ID.
 */
export function ledgerCounterpartyName(
  line: { id: string; agentId?: string | null },
  siblings: { id: string; agentId?: string | null; agent?: { name: string } | null }[],
  entryType?: string,
) {
  const skipCoAgents = entryType === "SETTLEMENT";
  const names = [
    ...new Set(
      siblings
        .filter((other) => other.id !== line.id && other.agentId !== line.agentId)
        .filter((other) => !skipCoAgents || !other.agentId)
        .map((other) => other.agent?.name || "Company"),
    ),
  ];
  return names.join(", ") || "Company";
}
