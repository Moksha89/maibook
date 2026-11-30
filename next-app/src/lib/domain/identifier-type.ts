export type IdentifierAgentKind = "AGENT" | "SUB_AGENT";

/** ID type follows the first selected person: a sub-agent person yields a SUB_AGENT ID, otherwise AGENT. */
export function identifierTypeFromPeople(people: { id: string; type: IdentifierAgentKind }[], agentIds: string[]): IdentifierAgentKind {
  const firstId = agentIds[0];
  if (!firstId) return "AGENT";
  const first = people.find((person) => person.id === firstId);
  return first?.type === "SUB_AGENT" ? "SUB_AGENT" : "AGENT";
}
