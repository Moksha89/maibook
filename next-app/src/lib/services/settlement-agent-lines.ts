import "server-only";

import { db } from "@/lib/db";

/** Agent ledger lines (in posting order) for each settlement id, from the settlement's live ledger entry. */
export async function settlementAgentLines(settlementIds: string[]) {
  const map = new Map<string, { name: string; rate: string }[]>();
  if (!settlementIds.length) return map;
  const entries = await db.ledgerEntry.findMany({
    where: { sourceEntity: "Settlement", sourceId: { in: settlementIds }, deletedAt: null },
    select: { sourceId: true, lines: { where: { accountType: "AGENT" }, orderBy: { sequence: "asc" }, select: { rate: true, agent: { select: { name: true } } } } },
  });
  for (const entry of entries) if (entry.sourceId) map.set(entry.sourceId, entry.lines.map((line) => ({ name: line.agent?.name ?? "-", rate: line.rate.toString() })));
  return map;
}
