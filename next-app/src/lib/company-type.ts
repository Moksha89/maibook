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

export type SidebarAgentRow = {
  key: string;
  agentId: string;
  identifierId: string | null;
  label: string;
  agentName: string;
  identifierName: string | null;
  /** Self: true when this agent no longer holds the ID (it was unassigned or moved to someone else). The row stays, at the bottom, with the ID in red. */
  unassigned: boolean;
};

/** One agent–ID link for the Self sidebar. open = current assignment; closed links and settlement history keep the ID visible after it is unassigned. */
export type SidebarAssignment = { agentId: string; identifierId: string; identifierName: string; agentName?: string; open?: boolean };

/** Red text for an unassigned ID — used only in the Self company agent sidebar. */
export const UNASSIGNED_ID_CLASS = "text-[#d92d20]";

/**
 * Agent sidebar rows. WhatsApp: one row per agent, just the name (unchanged).
 * Self: one row per agent–ID pair, "NAME (ID NAME)" using the ID's name (never a database id), tied to that ID;
 * an agent with no ID under this company shows just the name. IDs sorted by name.
 * A pair whose assignment was closed (ID unassigned or moved) is kept, flagged unassigned and labelled "NAME [ID NAME]"
 * (the sidebar shows the ID in red), so the old entries stay reachable. Unassigned rows go below all other rows,
 * keeping the same order inside each group. Display only: nothing here changes amounts or which entries a row shows.
 */
export function sidebarAgentRows(type: string | null | undefined, agents: { id: string; name: string }[], assignments: SidebarAssignment[]): SidebarAgentRow[] {
  const plain = (agent: { id: string; name: string }): SidebarAgentRow => ({ key: agent.id, agentId: agent.id, identifierId: null, label: agent.name, agentName: agent.name, identifierName: null, unassigned: false });
  if (type !== "SELF") return agents.map(plain);
  const rows = agents.flatMap((agent): SidebarAgentRow[] => {
    const ids = new Map<string, { name: string; open: boolean }>();
    for (const row of assignments) {
      if (row.agentId !== agent.id) continue;
      const seen = ids.get(row.identifierId);
      ids.set(row.identifierId, { name: row.identifierName, open: Boolean(seen?.open) || row.open !== false });
    }
    if (!ids.size) return [plain(agent)];
    return [...ids].sort((a, b) => a[1].name.localeCompare(b[1].name, "en", { sensitivity: "base" })).map(([identifierId, { name, open }]) => ({ key: `${agent.id}:${identifierId}`, agentId: agent.id, identifierId, label: open ? `${agent.name} (${name})` : `${agent.name} [${name}]`, agentName: agent.name, identifierName: name, unassigned: !open }));
  });
  return [...rows.filter((row) => !row.unassigned), ...rows.filter((row) => row.unassigned)];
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
