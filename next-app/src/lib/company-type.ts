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
  /** Self: true when this agent no longer holds the ID (it was unassigned or moved to someone else). The row stays, with the ID shown in red. */
  unassigned: boolean;
  /** Self: who holds the ID now when it moved away from this agent; shown muted after the label as "→ NEW AGENT". */
  newAgentNames: string[];
};

/** One agent–ID link for the Self sidebar. open = current assignment; closed links and settlement history keep the ID visible after it is unassigned. */
export type SidebarAssignment = { agentId: string; identifierId: string; identifierName: string; agentName?: string; open?: boolean };

/** Red text for an ID that was unassigned from the agent whose view it is in (Self company view). */
export const UNASSIGNED_ID_CLASS = "text-[#d92d20]";

/** Muted suffix naming who holds a moved ID now: " → COMP" (empty when nobody does). */
export function newHolderSuffix(newAgentNames: string[] = []) {
  return newAgentNames.length ? ` → ${newAgentNames.join(", ")}` : "";
}

/** Current holders of each ID: identifierId -> agent names (in assignment order, de-duplicated). */
function openHolders(assignments: SidebarAssignment[], agentNames: Map<string, string>) {
  const holders = new Map<string, { agentId: string; name: string }[]>();
  for (const row of assignments) {
    if (row.open === false) continue;
    const list = holders.get(row.identifierId) ?? [];
    if (!list.some((item) => item.agentId === row.agentId)) list.push({ agentId: row.agentId, name: row.agentName ?? agentNames.get(row.agentId) ?? "" });
    holders.set(row.identifierId, list);
  }
  return holders;
}

/**
 * For one ledger line in a Self company: is the line's agent still on the line's ID? null = still assigned (show normally);
 * otherwise the ID was unassigned from that agent, and newAgentNames lists who holds it now (may be empty).
 */
export function identifierAssignmentState(agentId: string | null | undefined, identifierId: string, openAssignments: { agentId: string; identifierId: string; agentName?: string }[]) {
  if (!agentId) return null;
  const holders = openAssignments.filter((row) => row.identifierId === identifierId);
  if (holders.some((row) => row.agentId === agentId)) return null;
  return { unassigned: true as const, newAgentNames: [...new Set(holders.map((row) => row.agentName ?? "").filter(Boolean))] };
}

/** Split a remark around the first whole-word occurrence of the ID name, so the ID part can be styled. null when the ID is not in the text. */
export function splitOnIdentifier(text: string, identifierName: string): [string, string, string] | null {
  if (!identifierName) return null;
  const escaped = identifierName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(^|[^A-Za-z0-9])(${escaped})(?![A-Za-z0-9])`, "i").exec(text);
  if (!match) return null;
  const start = match.index + match[1].length;
  return [text.slice(0, start), text.slice(start, start + match[2].length), text.slice(start + match[2].length)];
}

/**
 * Agent sidebar rows. WhatsApp: one row per agent, just the name (unchanged).
 * Self: one row per agent–ID pair, "NAME (ID NAME)" using the ID's name (never a database id), tied to that ID;
 * an agent with no ID under this company shows just the name. IDs sorted by name.
 * A pair whose assignment was closed (ID unassigned or moved) is kept in place, flagged unassigned and labelled "NAME [ID NAME]"
 * (the page shows the ID in red, plus a muted "→ NEW AGENT" when someone else holds it now), so the old entries stay reachable.
 */
export function sidebarAgentRows(type: string | null | undefined, agents: { id: string; name: string }[], assignments: SidebarAssignment[]): SidebarAgentRow[] {
  const plain = (agent: { id: string; name: string }): SidebarAgentRow => ({ key: agent.id, agentId: agent.id, identifierId: null, label: agent.name, agentName: agent.name, identifierName: null, unassigned: false, newAgentNames: [] });
  if (type !== "SELF") return agents.map(plain);
  const agentNames = new Map(agents.map((agent) => [agent.id, agent.name]));
  const holders = openHolders(assignments, agentNames);
  return agents.flatMap((agent): SidebarAgentRow[] => {
    const ids = new Map<string, { name: string; open: boolean }>();
    for (const row of assignments) {
      if (row.agentId !== agent.id) continue;
      const seen = ids.get(row.identifierId);
      ids.set(row.identifierId, { name: row.identifierName, open: Boolean(seen?.open) || row.open !== false });
    }
    if (!ids.size) return [plain(agent)];
    return [...ids].sort((a, b) => a[1].name.localeCompare(b[1].name, "en", { sensitivity: "base" })).map(([identifierId, { name, open }]) => {
      const newAgentNames = open ? [] : (holders.get(identifierId) ?? []).filter((item) => item.agentId !== agent.id).map((item) => item.name).filter(Boolean);
      return { key: `${agent.id}:${identifierId}`, agentId: agent.id, identifierId, label: open ? `${agent.name} (${name})` : `${agent.name} [${name}]`, agentName: agent.name, identifierName: name, unassigned: !open, newAgentNames };
    });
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
