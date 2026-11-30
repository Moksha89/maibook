/** Company type (Self / WhatsApp). Client-safe helpers. */
export const COMPANY_TYPES = ["SELF", "WHATSAPP"] as const;
export type CompanyTypeValue = (typeof COMPANY_TYPES)[number];

export function companyTypeLabel(type: string | null | undefined) {
  return type === "SELF" ? "Self" : type === "WHATSAPP" ? "WhatsApp" : "-";
}

/**
 * Which company-page interface to render. Both types use the standard (WhatsApp) interface today;
 * the only Self difference is the agent sidebar labels (see sidebarAgentRows). Plug a Self view in here later.
 */
export function companyInterface(type: string | null | undefined): "standard" {
  void type;
  return "standard";
}

export type SidebarAgentRow = { key: string; agentId: string; identifierId: string | null; label: string };

/**
 * Agent sidebar rows. WhatsApp: one row per agent, just the name (unchanged).
 * Self: one row per agent–ID pair, "NAME (ID NAME)" using the ID's name (never a database id), tied to that ID;
 * an agent with no ID under this company shows just the name. IDs sorted by name.
 */
export function sidebarAgentRows(type: string | null | undefined, agents: { id: string; name: string }[], assignments: { agentId: string; identifierId: string; identifierName: string }[]): SidebarAgentRow[] {
  if (type !== "SELF") return agents.map((agent) => ({ key: agent.id, agentId: agent.id, identifierId: null, label: agent.name }));
  return agents.flatMap((agent): SidebarAgentRow[] => {
    const ids = new Map<string, string>();
    for (const row of assignments) if (row.agentId === agent.id) ids.set(row.identifierId, row.identifierName);
    if (!ids.size) return [{ key: agent.id, agentId: agent.id, identifierId: null, label: agent.name }];
    return [...ids].sort((a, b) => a[1].localeCompare(b[1], "en", { sensitivity: "base" })).map(([identifierId, name]) => ({ key: `${agent.id}:${identifierId}`, agentId: agent.id, identifierId, label: `${agent.name} (${name})` }));
  });
}

/** Running balance recomputed over a filtered set of ledger lines (oldest first): each line moves the balance by closing − opening. */
export function filteredRunningBalances(lines: { id: string; openingBalance: number; closingBalance: number; deleted?: boolean }[]) {
  const result = new Map<string, { opening: number; closing: number }>();
  let balance = 0;
  for (const line of lines) {
    if (line.deleted) continue;
    const opening = balance;
    balance += line.closingBalance - line.openingBalance;
    result.set(line.id, { opening, closing: balance });
  }
  return { byLine: result, closing: balance };
}
