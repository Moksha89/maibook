import type { Prisma } from "@prisma/client";

import { decimal, effectiveAgentPercentage, type DecimalInput } from "@/lib/domain/finance";

type Tx = Prisma.TransactionClient;

/** Agent commission (CM): OVERALL = % of the total settlement; COMPANY_PROFIT = % of our share (total − agent shares) before upline. */
export type CommissionMode = "OVERALL" | "COMPANY_PROFIT";
export const commissionModes: CommissionMode[] = ["OVERALL", "COMPANY_PROFIT"];
export type AgentSplit = { agentId: string; splitPercentage: number; commissionMode?: CommissionMode | null; commissionPercentage?: number | null };
type DecimalLike = number | string | { toString(): string };
export type AgentAssignmentRow = { effectiveFrom: Date; effectiveTo?: Date | null; agentId: string | null; splitPercentage?: DecimalLike | null; position?: number | null; commissionMode?: string | null; commissionPercentage?: DecimalLike | null };

/** Normalised commission of a stored/parsed row: null when off or invalid. */
export function commissionOf(row: { commissionMode?: string | null; commissionPercentage?: DecimalLike | null }): { mode: CommissionMode; percentage: number } | null {
  if (!row.commissionMode || !commissionModes.includes(row.commissionMode as CommissionMode) || row.commissionPercentage == null || row.commissionPercentage === "") return null;
  const percentage = Number(typeof row.commissionPercentage === "object" ? row.commissionPercentage.toString() : row.commissionPercentage);
  if (!Number.isFinite(percentage) || percentage <= 0) return null;
  return { mode: row.commissionMode as CommissionMode, percentage: Math.round(percentage * 10000) / 10000 };
}

const asPercent = (value: AgentAssignmentRow["splitPercentage"]) => {
  const n = value == null || value === "" ? 100 : Number(typeof value === "object" ? value.toString() : value);
  return Number.isFinite(n) ? n : 100;
};

const round4 = (value: number) => Math.round(value * 10000) / 10000;

/** Whole money, same rule as the rest of the app (half away from zero, never "-0"). */
export function wholeMoney(value: number) {
  if (!Number.isFinite(value)) return 0;
  return Math.sign(value) * Math.round(Math.abs(value)) || 0;
}

export function agentRateTotal(rows: AgentSplit[]) {
  return round4(rows.reduce((sum, row) => sum + row.splitPercentage, 0));
}

export function validateAgentSplits(rows: AgentSplit[]): { ok: true } | { ok: false; message: string } {
  if (rows.length === 0) return { ok: true };
  if (rows.some((row) => !row.agentId)) return { ok: false, message: "Select an agent for each row." };
  if (new Set(rows.map((row) => row.agentId)).size !== rows.length) return { ok: false, message: "Each agent can only appear once." };
  for (const row of rows) {
    if (!Number.isFinite(row.splitPercentage) || row.splitPercentage < 0 || row.splitPercentage > 100) {
      return { ok: false, message: "Each percentage must be at least 0 and at most 100." };
    }
  }
  for (const row of rows) {
    if (row.commissionMode == null) continue;
    if (!commissionModes.includes(row.commissionMode)) return { ok: false, message: "Choose Overall or Company profit for each commission." };
    const pct = Number(row.commissionPercentage);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return { ok: false, message: "Each commission % must be greater than 0 and at most 100." };
  }
  if (rows.some((row) => row.splitPercentage === 0 && !commissionOf(row))) {
    return { ok: false, message: "A 0% share is allowed only when commission is on." };
  }
  const total = agentRateTotal(rows);
  if (total > 100) return { ok: false, message: `Agent percentages cannot exceed 100% (currently ${total}%).` };
  return { ok: true };
}

export function parseAgentSplits(formData: FormData): { ok: true; splits: AgentSplit[] } | { ok: false; message: string } {
  const ids = formData.getAll("agentIds").map(String);
  const pcts = formData.getAll("agentSplits").map(String);
  const modes = formData.getAll("agentCommissionModes").map(String);
  const cms = formData.getAll("agentCommissionPcts").map(String);
  const rows: AgentSplit[] = [];
  for (let index = 0; index < Math.max(ids.length, pcts.length); index += 1) {
    const agentId = (ids[index] || "").trim();
    const raw = (pcts[index] || "").trim();
    if (!agentId && !raw) continue;
    if (!agentId) return { ok: false, message: "Select an agent for each row." };
    const mode = (modes[index] || "").trim();
    const cm = (cms[index] || "").trim();
    rows.push(mode ? { agentId, splitPercentage: Number(raw), commissionMode: mode as CommissionMode, commissionPercentage: cm === "" ? Number.NaN : Number(cm) } : { agentId, splitPercentage: Number(raw) });
  }
  const checked = validateAgentSplits(rows);
  if (!checked.ok) return checked;
  return { ok: true, splits: rows };
}

export function primaryAgentId(splits: AgentSplit[]): string | null {
  if (!splits.length) return null;
  return [...splits].sort((left, right) => right.splitPercentage - left.splitPercentage)[0].agentId;
}

/**
 * The agent a settlement / ID is filed under.
 * SubAgent IDs: the first assignment row is the primary sub-agent (the rest are secondaries).
 * Normal IDs keep the existing rule (largest percentage).
 */
export function settlementPrimaryAgentId(type: "AGENT" | "SUB_AGENT", splits: AgentSplit[]): string | null {
  if (!splits.length) return null;
  return type === "SUB_AGENT" ? splits[0].agentId : primaryAgentId(splits);
}

/** "Primary" / "Secondary" for a multi sub-agent ID row, otherwise null. */
export function subAgentRole(type: "AGENT" | "SUB_AGENT" | undefined, index: number, count: number): "Primary" | "Secondary" | null {
  if (type !== "SUB_AGENT" || count < 2) return null;
  return index === 0 ? "Primary" : "Secondary";
}

/** "NAME 82%" per row (" CM" when that agent has commission on); Primary/Secondary only when `type` is passed (forms). */
export function formatAgentSplits(rows: { name: string; splitPercentage: number; commissionMode?: string | null }[], type?: "AGENT" | "SUB_AGENT") {
  if (!rows.length) return "-";
  return rows.map((row, index) => {
    const role = subAgentRole(type, index, rows.length);
    return `${row.name} ${round4(row.splitPercentage)}%${row.commissionMode ? " CM" : ""}${role ? ` (${role})` : ""}`;
  }).join(" · ");
}

export type SettlementAgentShare = { name: string; percent: number; share: number };

/**
 * Display-only: each sub-agent's OWN % of the total and own share for a posted SubAgent settlement (single or multi).
 * Ledger lines store a fraction rate: the primary (first line) stores the remainder it passes to us, so its own % = 100 − rate%;
 * secondaries store their own %. Without ledger lines (e.g. a reversed settlement) falls back to the settlement's
 * stored agent % (our remainder), own % = 100 − that. Share = settlement × own% (signed like other settlement shares).
 * Returns null for normal (AGENT) IDs, which keep their existing columns. Ledger math is unchanged.
 */
export function multiSubAgentShares(type: "AGENT" | "SUB_AGENT" | undefined, amount: DecimalInput, lines: { name: string; rate: number | string | { toString(): string } }[], fallback?: { name: string; agentPercentage: number | string | { toString(): string } }): SettlementAgentShare[] | null {
  if (type !== "SUB_AGENT") return null;
  const settlement = decimal(amount);
  const num = (value: number | string | { toString(): string }) => decimal(typeof value === "object" ? value.toString() : value);
  const share = (percent: ReturnType<typeof decimal>) => Number(settlement.mul(percent).div(100).toDecimalPlaces(8).toString());
  if (!lines.length) {
    if (!fallback) return null;
    const percent = decimal(100).sub(num(fallback.agentPercentage));
    return [{ name: fallback.name, percent: round4(Number(percent.toString())), share: share(percent) }];
  }
  return lines.map((line, index) => {
    const ratePct = num(line.rate).mul(100);
    const percent = index === 0 ? decimal(100).sub(ratePct) : ratePct;
    return { name: line.name, percent: round4(Number(percent.toString())), share: share(percent) };
  });
}

/** "NAME 82% · NAME 5%" — no Primary/Secondary labels (those stay on the ID forms and settlement form preview). */
export function formatAgentShareNames(parts: SettlementAgentShare[]) {
  return parts.map((part) => `${part.name} ${part.percent}%`).join(" · ");
}

export type SubAgentBreakdown = {
  /** Settlement magnitude (always positive). */
  total: ReturnType<typeof decimal>;
  primary: { agentId: string; percentage: number; share: ReturnType<typeof decimal> };
  secondaries: { agentId: string; percentage: number; share: ReturnType<typeof decimal> }[];
  /** What the primary passes to us before paying secondaries: total × (100 − P)%. */
  grossOurs: ReturnType<typeof decimal>;
  /** Our share after paying the secondaries: total × (100 − P − ΣS)%. */
  ours: ReturnType<typeof decimal>;
  upline: ReturnType<typeof decimal>;
  /** Company profit = ours − upline. */
  companyProfit: ReturnType<typeof decimal>;
};

/**
 * Multi sub-agent rule. Every % is taken from the total settlement.
 * The first row (primary) keeps P% and passes the remainder (100 − P)% to us;
 * each secondary's S% is paid to that secondary out of our remainder; the upline % comes out of what is left.
 */
export function subAgentBreakdown(amount: DecimalInput, splits: AgentSplit[], uplinePercentage: DecimalInput = 0): SubAgentBreakdown {
  if (!splits.length) throw new Error("Link an agent to this ID before posting a settlement.");
  const checked = validateAgentSplits(splits);
  if (!checked.ok) throw new Error(checked.message);
  const total = decimal(amount).abs();
  const pct = (value: DecimalInput) => total.mul(value).div(100).toDecimalPlaces(8);
  const [first, ...rest] = splits;
  const primary = { agentId: first.agentId, percentage: first.splitPercentage, share: pct(first.splitPercentage) };
  const secondaries = rest.map((row) => ({ agentId: row.agentId, percentage: row.splitPercentage, share: pct(row.splitPercentage) }));
  const grossOurs = pct(decimal(100).sub(first.splitPercentage));
  const ours = pct(decimal(100).sub(agentRateTotal(splits)));
  const upline = pct(uplinePercentage);
  return { total, primary, secondaries, grossOurs, ours, upline, companyProfit: ours.sub(upline) };
}

/**
 * Divide an already-computed coin or cash total in proportion to each agent's percentage.
 * A single agent keeps the exact amount (no extra rounding). Multiple agents are rounded to whole money,
 * and any remainder goes to the largest percentage (first row if tied).
 */
export function splitWholeAmount(total: number, splits: AgentSplit[]): { agentId: string; amount: number }[] {
  if (!splits.length) return [];
  const checked = validateAgentSplits(splits);
  if (!checked.ok) throw new Error(checked.message);
  if (splits.length === 1) return [{ agentId: splits[0].agentId, amount: total }];
  const share = agentRateTotal(splits);
  if (share <= 0) throw new Error("Agent percentages must be greater than 0.");
  const target = wholeMoney(total);
  const parts = splits.map((row, index) => {
    const raw = total * (row.splitPercentage / share);
    return { agentId: row.agentId, amount: wholeMoney(raw), splitPercentage: row.splitPercentage, index };
  });
  const diff = target - parts.reduce((sum, part) => sum + part.amount, 0);
  if (diff !== 0) {
    const largest = [...parts].sort((left, right) => right.splitPercentage - left.splitPercentage || left.index - right.index)[0];
    largest.amount += diff;
  }
  return parts.map(({ agentId, amount }) => ({ agentId, amount }));
}


export type AgentSettlementPosting = {
  agentId: string;
  coins: ReturnType<typeof decimal>;
  rate: ReturnType<typeof decimal>;
  cash: ReturnType<typeof decimal>;
};

/**
 * Ledger figures for each agent on a settlement. Every row keeps the full settlement coins and cash = coins × rate.
 * Normal ID: coins = −settlement, each agent at its own rate (the agent's share, owed by us).
 * SubAgent ID, primary (first row) at P%: coins = +settlement, rate = (100 − P)% — the remainder the primary passes to us
 *   (a single sub-agent ID is exactly this, unchanged).
 * SubAgent ID, each secondary at S%: S% of the total paid to that secondary from our share, posted like an agent
 *   share: coins = −settlement, rate = S%. Net of all lines = settlement × (100 − P − ΣS)% = our share.
 */
export function agentSettlementPostings(amount: DecimalInput, type: "AGENT" | "SUB_AGENT", splits: AgentSplit[]): AgentSettlementPosting[] {
  if (!splits.length) throw new Error("Link an agent to this ID before posting a settlement.");
  const checked = validateAgentSplits(splits);
  if (!checked.ok) throw new Error(checked.message);
  const settlement = decimal(amount);
  const coins = type === "SUB_AGENT" ? settlement : settlement.neg();
  if (type === "AGENT") {
    return splits.map((row) => {
      const rate = decimal(row.splitPercentage).div(100).toDecimalPlaces(8);
      const cash = coins.mul(rate).toDecimalPlaces(8);
      return { agentId: row.agentId, coins, rate, cash };
    });
  }
  const [primary, ...secondaries] = splits;
  const primaryRate = effectiveAgentPercentage("SUB_AGENT", primary.splitPercentage).div(100).toDecimalPlaces(8);
  const rows: AgentSettlementPosting[] = [{ agentId: primary.agentId, coins, rate: primaryRate, cash: coins.mul(primaryRate).toDecimalPlaces(8) }];
  const secondaryCoins = settlement.neg();
  for (const row of secondaries) {
    const rate = decimal(row.splitPercentage).div(100).toDecimalPlaces(8);
    rows.push({ agentId: row.agentId, coins: secondaryCoins, rate, cash: secondaryCoins.mul(rate).toDecimalPlaces(8) });
  }
  return rows;
}

export type AgentCommission = { agentId: string; mode: CommissionMode; percentage: number; base: ReturnType<typeof decimal>; amount: ReturnType<typeof decimal> };

/**
 * Agent commission (CM) for a settlement, one item per agent/sub-agent with CM on.
 * Only positive settlement amounts carry commission (for every CM agent, normal or sub-agent, whoever owes whom);
 * a negative (minus) settlement posts no commission at all.
 * OVERALL: CM% × total settlement. COMPANY_PROFIT: CM% × our share before upline = total × (100 − Σ agent %)/100.
 * Amounts are positive magnitudes; posting makes them payable to the agent and deducts them from company profit.
 * `postings`/`type` are kept for callers; the direction of each agent's line no longer gates commission.
 */
export function settlementCommissions(amount: DecimalInput, splits: AgentSplit[], postings: { agentId: string; cash: ReturnType<typeof decimal> }[] = [], type: "AGENT" | "SUB_AGENT" = "AGENT"): AgentCommission[] {
  void postings; void type;
  const total = decimal(amount);
  if (!total.isPositive() || total.isZero()) return [];
  const ours = total.mul(decimal(100).sub(agentRateTotal(splits))).div(100);
  const result: AgentCommission[] = [];
  for (const row of splits) {
    const cm = commissionOf(row);
    if (!cm) continue;
    const base = (cm.mode === "OVERALL" ? total : ours).toDecimalPlaces(8);
    const value = base.mul(cm.percentage).div(100).toDecimalPlaces(8);
    if (value.gt(0)) result.push({ agentId: row.agentId, mode: cm.mode, percentage: cm.percentage, base, amount: value });
  }
  return result;
}

/** Report/export cell for a settlement's commission: blank (not "0") when there is none, else whole money. */
export function commissionCell(value: DecimalLike | null | undefined): string {
  const n = Number(value == null ? 0 : typeof value === "object" ? value.toString() : value);
  if (!Number.isFinite(n) || Math.round(Math.abs(n)) === 0) return "";
  return String(Math.sign(n) * Math.round(Math.abs(n)));
}

/** Total commission (CM) a settlement of `amount` would post, as a plain number (0 when none or the ID is not ready). Client-safe preview. */
export function previewCommissionTotal(amount: number, type: "AGENT" | "SUB_AGENT", splits: AgentSplit[], onlyAgentId?: string | null): number {
  if (!Number.isFinite(amount) || amount <= 0 || !splits.some((row) => commissionOf(row))) return 0;
  try {
    const rows = settlementCommissions(amount, splits, agentSettlementPostings(amount, type, splits), type).filter((row) => !onlyAgentId || row.agentId === onlyAgentId);
    return Number(rows.reduce((sum, row) => sum.add(row.amount), decimal(0)).toString());
  } catch {
    return 0;
  }
}

/** Order-sensitive comparison: for SubAgent IDs the first row is the primary, so a reorder is a real change. */
export function sameAgentList(left: AgentSplit[], right: AgentSplit[]) {
  if (left.length !== right.length) return false;
  const cmKey = (row: AgentSplit) => { const cm = commissionOf(row); return cm ? `${cm.mode}:${cm.percentage}` : ""; };
  return left.every((row, index) => row.agentId === right[index].agentId && round4(row.splitPercentage) === round4(right[index].splitPercentage) && cmKey(row) === cmKey(right[index]));
}

export function sameAgentSet(left: AgentSplit[], right: AgentSplit[]) {
  if (left.length !== right.length) return false;
  const key = (rows: AgentSplit[]) => [...rows].map((row) => `${row.agentId}:${round4(row.splitPercentage)}`).sort().join("|");
  return key(left) === key(right);
}

/** Agents assigned to an ID at a moment, with their actual %, in form order (first = primary). Empty after an unassign until a new set is saved. */
export function agentsAt(history: AgentAssignmentRow[], at: Date): AgentSplit[] {
  const rows = [...history].sort((left, right) => left.effectiveFrom.getTime() - right.effectiveFrom.getTime() || (left.position ?? 0) - (right.position ?? 0));
  const result: AgentSplit[] = [];
  for (const row of rows) {
    const start = row.effectiveFrom.getTime();
    const end = row.effectiveTo ? row.effectiveTo.getTime() : Number.POSITIVE_INFINITY;
    if (start <= at.getTime() && at.getTime() < end && row.agentId) {
      const cm = commissionOf(row);
      result.push(cm ? { agentId: row.agentId, splitPercentage: asPercent(row.splitPercentage), commissionMode: cm.mode, commissionPercentage: cm.percentage } : { agentId: row.agentId, splitPercentage: asPercent(row.splitPercentage) });
    }
  }
  return result;
}

/** Largest-split agent assigned at a moment. Kept for existing lookups. */
export function agentAt(history: AgentAssignmentRow[], at: Date): string | null {
  return primaryAgentId(agentsAt(history, at));
}

/** Close the open set and, when splits are provided, open that set from `at`. Does not rewrite posted settlements. No-ops if the open set is unchanged. */
export async function recordIdentifierAgentSet(tx: Tx, identifierId: string, splits: AgentSplit[], at = new Date()) {
  const checked = validateAgentSplits(splits);
  if (!checked.ok) throw new Error(checked.message);
  const open = await tx.identifierAgentAssignment.findMany({
    where: { identifierId, effectiveTo: null },
    orderBy: [{ effectiveFrom: "asc" }, { position: "asc" }],
  });
  const current: AgentSplit[] = open.map((row) => { const cm = commissionOf(row); return { agentId: row.agentId, splitPercentage: asPercent(row.splitPercentage), commissionMode: cm?.mode ?? null, commissionPercentage: cm?.percentage ?? null }; });
  if (sameAgentList(current, splits)) return { changed: false };
  for (const row of open) {
    if (row.effectiveFrom.getTime() >= at.getTime()) {
      await tx.identifierAgentAssignment.delete({ where: { id: row.id } });
      continue;
    }
    await tx.identifierAgentAssignment.update({ where: { id: row.id }, data: { effectiveTo: at } });
  }
  for (const [position, row] of splits.entries()) {
    const cm = commissionOf(row);
    await tx.identifierAgentAssignment.create({ data: { identifierId, agentId: row.agentId, splitPercentage: row.splitPercentage, position, effectiveFrom: at, commissionMode: cm?.mode ?? null, commissionPercentage: cm?.percentage ?? null } });
  }
  return { changed: true };
}

/** Close the open assignment (if any) and, when agentId is set, open a 100% assignment from `at`. Does not rewrite posted settlements. */
export async function recordIdentifierAgentAssignment(tx: Tx, identifierId: string, agentId: string | null, at = new Date()) {
  return recordIdentifierAgentSet(tx, identifierId, agentId ? [{ agentId, splitPercentage: 100 }] : [], at);
}
