import { describe, expect, it } from "vitest";

import { calculateSettlement, effectiveAgentPercentage } from "@/lib/domain/finance";
import { agentAt, commissionCell, commissionOf, parseAgentSplits, previewCommissionTotal, settlementCommissions, agentRateTotal, agentSettlementPostings, agentsAt, formatAgentShareNames, formatAgentSplits, multiSubAgentShares, sameAgentList, sameAgentSet, settlementPrimaryAgentId, splitWholeAmount, subAgentBreakdown, validateAgentSplits } from "./identifier-agent-assignment";

const at = (iso: string) => new Date(iso);

describe("validateAgentSplits", () => {
  it("accepts no agents and a single agent at any rate up to 100%", () => {
    expect(validateAgentSplits([])).toEqual({ ok: true });
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 100 }])).toEqual({ ok: true });
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 80 }])).toEqual({ ok: true });
  });

  it("allows combined percentages up to 100% and rejects anything over", () => {
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 70 }, { agentId: "b", splitPercentage: 30 }])).toEqual({ ok: true });
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 40 }, { agentId: "b", splitPercentage: 30 }])).toEqual({ ok: true });
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 70 }, { agentId: "b", splitPercentage: 40 }]).ok).toBe(false);
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 50 }, { agentId: "a", splitPercentage: 50 }]).ok).toBe(false);
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 0 }]).ok).toBe(false);
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: -1 }]).ok).toBe(false);
  });

  it("allows a 0% share only when commission is on with a valid CM %", () => {
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 0, commissionMode: "OVERALL", commissionPercentage: 2 }])).toEqual({ ok: true });
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 0, commissionMode: "COMPANY_PROFIT", commissionPercentage: 10 }])).toEqual({ ok: true });
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 0, commissionMode: "OVERALL", commissionPercentage: 0 }]).ok).toBe(false);
    expect(validateAgentSplits([{ agentId: "a", splitPercentage: 40 }, { agentId: "b", splitPercentage: 0, commissionMode: "OVERALL", commissionPercentage: 2 }])).toEqual({ ok: true });
  });

  it("sums agent percentages as the ID rate", () => {
    expect(agentRateTotal([{ agentId: "a", splitPercentage: 40 }, { agentId: "b", splitPercentage: 30 }])).toBe(70);
    expect(agentRateTotal([{ agentId: "a", splitPercentage: 80 }])).toBe(80);
    expect(agentRateTotal([{ agentId: "a", splitPercentage: 0, commissionMode: "OVERALL", commissionPercentage: 2 }])).toBe(0);
  });
});

describe("splitWholeAmount", () => {
  it("is a no-op for a single agent, including fractional amounts", () => {
    expect(splitWholeAmount(-80000, [{ agentId: "a", splitPercentage: 100 }])).toEqual([{ agentId: "a", amount: -80000 }]);
    expect(splitWholeAmount(-80000.4, [{ agentId: "a", splitPercentage: 80 }])).toEqual([{ agentId: "a", amount: -80000.4 }]);
  });

  it("divides already-computed coins in proportion to each agent's percentage and gives leftover whole money to the largest", () => {
    expect(splitWholeAmount(-80000, [{ agentId: "a", splitPercentage: 70 }, { agentId: "b", splitPercentage: 30 }])).toEqual([
      { agentId: "a", amount: -56000 },
      { agentId: "b", amount: -24000 },
    ]);
    expect(splitWholeAmount(-70000, [{ agentId: "a", splitPercentage: 40 }, { agentId: "b", splitPercentage: 30 }])).toEqual([
      { agentId: "a", amount: -40000 },
      { agentId: "b", amount: -30000 },
    ]);
    expect(splitWholeAmount(100, [{ agentId: "a", splitPercentage: 33.3333 }, { agentId: "b", splitPercentage: 33.3333 }, { agentId: "c", splitPercentage: 33.3334 }])).toEqual([
      { agentId: "a", amount: 33 },
      { agentId: "b", amount: 33 },
      { agentId: "c", amount: 34 },
    ]);
  });
});

describe("time-effective agent sets", () => {
  const history = [
    { effectiveFrom: at("2026-11-01T00:00:00Z"), effectiveTo: at("2026-11-20T10:00:00Z"), agentId: "agent-a", splitPercentage: 80 },
    { effectiveFrom: at("2026-11-20T10:00:00Z"), effectiveTo: null, agentId: "agent-a", splitPercentage: 56 },
    { effectiveFrom: at("2026-11-20T10:00:00Z"), effectiveTo: null, agentId: "agent-b", splitPercentage: 24 },
  ];

  it("uses the set in force at that moment and does not change earlier periods", () => {
    expect(agentsAt(history, at("2026-11-05T00:00:00Z"))).toEqual([{ agentId: "agent-a", splitPercentage: 80 }]);
    expect(agentAt(history, at("2026-11-05T00:00:00Z"))).toBe("agent-a");
    expect(agentsAt(history, at("2026-11-20T10:00:00Z"))).toEqual([
      { agentId: "agent-a", splitPercentage: 56 },
      { agentId: "agent-b", splitPercentage: 24 },
    ]);
    expect(agentAt(history, at("2026-11-20T10:00:00Z"))).toBe("agent-a");
  });

  it("returns no agents after an unassign, until a new assignment starts", () => {
    const unassigned = [{ effectiveFrom: at("2026-11-01T00:00:00Z"), effectiveTo: at("2026-11-20T10:00:00Z"), agentId: "agent-a", splitPercentage: 80 }];
    expect(agentsAt(unassigned, at("2026-11-21T00:00:00Z"))).toEqual([]);
    expect(agentAt(unassigned, at("2026-11-21T00:00:00Z"))).toBeNull();
  });

  it("treats a repeated single-agent set as unchanged", () => {
    expect(sameAgentSet([{ agentId: "a", splitPercentage: 80 }], [{ agentId: "a", splitPercentage: 80 }])).toBe(true);
    expect(sameAgentSet([{ agentId: "a", splitPercentage: 40 }, { agentId: "b", splitPercentage: 30 }], [{ agentId: "b", splitPercentage: 30 }, { agentId: "a", splitPercentage: 40 }])).toBe(true);
    expect(sameAgentSet([{ agentId: "a", splitPercentage: 80 }], [{ agentId: "a", splitPercentage: 40 }, { agentId: "b", splitPercentage: 30 }])).toBe(false);
  });
});

describe("agentSettlementPostings", () => {
  const asNumber = (rows: ReturnType<typeof agentSettlementPostings>) =>
    rows.map((row) => ({ agentId: row.agentId, coins: Number(row.coins.toString()), rate: Number(row.rate.toString()), cash: Number(row.cash.toString()) }));

  it("posts a normal multi-agent settlement at each agent's own rate, with the full settlement coins on every row", () => {
    expect(asNumber(agentSettlementPostings(500000, "AGENT", [
      { agentId: "upendra", splitPercentage: 40 },
      { agentId: "prasanna", splitPercentage: 10 },
    ]))).toEqual([
      { agentId: "upendra", coins: -500000, rate: 0.4, cash: -200000 },
      { agentId: "prasanna", coins: -500000, rate: 0.1, cash: -50000 },
    ]);
  });

  it("keeps a single-agent normal settlement on the full coins at that agent's rate", () => {
    expect(asNumber(agentSettlementPostings(1000000, "AGENT", [{ agentId: "upendra", splitPercentage: 40 }]))).toEqual([
      { agentId: "upendra", coins: -1000000, rate: 0.4, cash: -400000 },
    ]);
  });

  it("posts a multi sub-agent settlement: primary passes its remainder to us, the secondary is paid its own % from our share", () => {
    expect(asNumber(agentSettlementPostings(100000, "SUB_AGENT", [
      { agentId: "primary", splitPercentage: 82 },
      { agentId: "secondary", splitPercentage: 5 },
    ]))).toEqual([
      { agentId: "primary", coins: 100000, rate: 0.18, cash: 18000 },
      { agentId: "secondary", coins: -100000, rate: 0.05, cash: -5000 },
    ]);
  });

  it("uses the first row as primary regardless of size, and flips every line for a losing settlement", () => {
    const rows = asNumber(agentSettlementPostings(-100000, "SUB_AGENT", [
      { agentId: "small-primary", splitPercentage: 40 },
      { agentId: "big-secondary", splitPercentage: 50 },
    ]));
    expect(rows).toEqual([
      { agentId: "small-primary", coins: -100000, rate: 0.6, cash: -60000 },
      { agentId: "big-secondary", coins: 100000, rate: 0.5, cash: 50000 },
    ]);
    expect(rows.reduce((sum, row) => sum + row.cash, 0)).toBe(-10000);
  });

  it("keeps a single sub-agent settlement on the remainder rate", () => {
    expect(asNumber(agentSettlementPostings(1000000, "SUB_AGENT", [{ agentId: "vinayaka", splitPercentage: 80 }]))).toEqual([
      { agentId: "vinayaka", coins: 1000000, rate: 0.2, cash: 200000 },
    ]);
  });
});

describe("multi sub-agent rule (primary + secondaries)", () => {
  const n = (value: { toString(): string }) => Number(value.toString());
  const splits = [{ agentId: "primary", splitPercentage: 82 }, { agentId: "secondary", splitPercentage: 5 }];

  it("T=100000, primary 82, secondary 5: primary 82000, secondary 5000, ours 13000, upline taken from ours", () => {
    const result = subAgentBreakdown(100000, splits, 3);
    expect(n(result.primary.share)).toBe(82000);
    expect(result.secondaries.map((row) => n(row.share))).toEqual([5000]);
    expect(n(result.grossOurs)).toBe(18000);
    expect(n(result.ours)).toBe(13000);
    expect(n(result.upline)).toBe(3000);
    expect(n(result.companyProfit)).toBe(10000);
  });

  it("settlement totals agree with the per-agent lines (ours = 100 − P − ΣS, profit = ours − upline)", () => {
    const applied = effectiveAgentPercentage("SUB_AGENT", agentRateTotal(splits));
    expect(n(applied)).toBe(13);
    const calc = calculateSettlement(100000, applied, 3, "SUB_AGENT");
    expect(n(calc.agentShare)).toBe(13000);
    expect(n(calc.uplineShare)).toBe(3000);
    expect(n(calc.companyProfit)).toBe(10000);
    const net = agentSettlementPostings(100000, "SUB_AGENT", splits).reduce((sum, row) => sum + n(row.cash), 0);
    expect(net).toBe(13000);
  });

  it("supports several secondaries and rejects a total above 100", () => {
    const result = subAgentBreakdown(200000, [{ agentId: "p", splitPercentage: 70 }, { agentId: "s1", splitPercentage: 5 }, { agentId: "s2", splitPercentage: 2.5 }], 0);
    expect(n(result.primary.share)).toBe(140000);
    expect(result.secondaries.map((row) => n(row.share))).toEqual([10000, 5000]);
    expect(n(result.ours)).toBe(45000);
    expect(() => subAgentBreakdown(100000, [{ agentId: "p", splitPercentage: 82 }, { agentId: "s", splitPercentage: 20 }])).toThrow(/cannot exceed 100/);
    expect(() => agentSettlementPostings(100000, "SUB_AGENT", [{ agentId: "p", splitPercentage: 82 }, { agentId: "s", splitPercentage: 20 }])).toThrow(/cannot exceed 100/);
  });

  it("keeps an existing single sub-agent ID exactly as before (X = sub-agent %, we get 100 − X)", () => {
    const result = subAgentBreakdown(100000, [{ agentId: "pv", splitPercentage: 82 }], 0);
    expect(n(result.ours)).toBe(18000);
    expect(asRows(agentSettlementPostings(100000, "SUB_AGENT", [{ agentId: "pv", splitPercentage: 82 }]))).toEqual([{ agentId: "pv", coins: 100000, rate: 0.18, cash: 18000 }]);
  });

  it("picks the first row as primary for SubAgent IDs and keeps the largest % for normal IDs", () => {
    const rows = [{ agentId: "a", splitPercentage: 5 }, { agentId: "b", splitPercentage: 82 }];
    expect(settlementPrimaryAgentId("SUB_AGENT", rows)).toBe("a");
    expect(settlementPrimaryAgentId("AGENT", rows)).toBe("b");
    expect(settlementPrimaryAgentId("SUB_AGENT", [])).toBeNull();
  });

  it("orders assignments by position within the same set and treats a reorder as a change", () => {
    const at = new Date("2026-11-30T00:00:00Z");
    expect(agentsAt([
      { effectiveFrom: at, agentId: "second", splitPercentage: 82, position: 1 },
      { effectiveFrom: at, agentId: "first", splitPercentage: 5, position: 0 },
    ], at)).toEqual([{ agentId: "first", splitPercentage: 5 }, { agentId: "second", splitPercentage: 82 }]);
    const left = [{ agentId: "a", splitPercentage: 82 }, { agentId: "b", splitPercentage: 5 }];
    expect(sameAgentList(left, [...left])).toBe(true);
    expect(sameAgentList(left, [left[1], left[0]])).toBe(false);
  });

  it("shows each sub-agent's own % of the total and own share for a posted multi sub-agent settlement", () => {
    const parts = multiSubAgentShares("SUB_AGENT", 100000, [{ name: "P", rate: "0.18" }, { name: "S", rate: "0.05" }]);
    expect(parts).toEqual([{ name: "P", percent: 82, share: 82000 }, { name: "S", percent: 5, share: 5000 }]);
    expect(formatAgentShareNames(parts!)).toBe("P 82% · S 5%");
    expect(multiSubAgentShares("SUB_AGENT", -100000, [{ name: "P", rate: 0.18 }, { name: "S", rate: 0.05 }])!.map((part) => part.share)).toEqual([-82000, -5000]);
    // Single sub-agent IDs show the sub-agent's own % too (80%, not our 20%); ledger rate stays 0.2.
    expect(multiSubAgentShares("SUB_AGENT", 1000000, [{ name: "VINAYAKA", rate: "0.2" }])).toEqual([{ name: "VINAYAKA", percent: 80, share: 800000 }]);
    // No ledger lines (reversed): fall back to the stored remainder % (18 → own 82).
    expect(multiSubAgentShares("SUB_AGENT", 100000, [], { name: "PV", agentPercentage: "18" })).toEqual([{ name: "PV", percent: 82, share: 82000 }]);
    expect(multiSubAgentShares("AGENT", 100000, [{ name: "U", rate: 0.4 }, { name: "P", rate: 0.1 }])).toBeNull();
  });

  it("labels Primary and Secondary only for multi sub-agent IDs", () => {
    expect(formatAgentSplits([{ name: "PV", splitPercentage: 82 }, { name: "KITTU", splitPercentage: 5 }], "SUB_AGENT")).toBe("PV 82% (Primary) · KITTU 5% (Secondary)");
    expect(formatAgentSplits([{ name: "PV", splitPercentage: 82 }], "SUB_AGENT")).toBe("PV 82%");
    expect(formatAgentSplits([{ name: "U", splitPercentage: 40 }, { name: "P", splitPercentage: 10 }], "AGENT")).toBe("U 40% · P 10%");
  });
});

function asRows(rows: ReturnType<typeof agentSettlementPostings>) {
  return rows.map((row) => ({ agentId: row.agentId, coins: Number(row.coins.toString()), rate: Number(row.rate.toString()), cash: Number(row.cash.toString()) }));
}

describe("agent commission (CM)", () => {
  const cmTotal = (amount: number, type: "AGENT" | "SUB_AGENT", splits: Parameters<typeof settlementCommissions>[1]) =>
    settlementCommissions(amount, splits, agentSettlementPostings(amount, type, splits), type).map((row) => ({ agentId: row.agentId, base: Number(row.base.toString()), amount: Number(row.amount.toString()) }));

  it("Overall: CM% of the total settlement (normal ID, 1 lakh, agent 40%, CM 2%)", () => {
    expect(cmTotal(100000, "AGENT", [{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL", commissionPercentage: 2 }])).toEqual([{ agentId: "A", base: 100000, amount: 2000 }]);
  });

  it("0% share + commission only: agent share is 0, Overall uses the total, Co. profit uses our remaining share", () => {
    const overall = [{ agentId: "A", splitPercentage: 0, commissionMode: "OVERALL" as const, commissionPercentage: 2 }];
    const profit = [{ agentId: "A", splitPercentage: 0, commissionMode: "COMPANY_PROFIT" as const, commissionPercentage: 10 }];
    expect(cmTotal(100000, "AGENT", overall)).toEqual([{ agentId: "A", base: 100000, amount: 2000 }]);
    expect(cmTotal(100000, "AGENT", profit)).toEqual([{ agentId: "A", base: 100000, amount: 10000 }]);
    expect(agentSettlementPostings(100000, "AGENT", overall).map((row) => ({ agentId: row.agentId, coins: Number(row.coins.toString()), rate: Number(row.rate.toString()), cash: Number(row.cash.toString()) }))).toEqual([{ agentId: "A", coins: -100000, rate: 0, cash: 0 }]);
    expect(cmTotal(-100000, "AGENT", overall)).toEqual([]);
    expect(previewCommissionTotal(100000, "AGENT", overall)).toBe(2000);
    expect(previewCommissionTotal(-100000, "AGENT", overall)).toBe(0);
    const form = new FormData();
    form.append("agentIds", "A"); form.append("agentSplits", "0"); form.append("agentCommissionModes", "OVERALL"); form.append("agentCommissionPcts", "2");
    expect(parseAgentSplits(form)).toEqual({ ok: true, splits: [{ agentId: "A", splitPercentage: 0, commissionMode: "OVERALL", commissionPercentage: 2 }] });
  });

  it("Company profit: CM% of our share before upline (normal ID, 1 lakh, agent 40% → ours 60,000, CM 10% = 6,000)", () => {
    expect(cmTotal(100000, "AGENT", [{ agentId: "A", splitPercentage: 40, commissionMode: "COMPANY_PROFIT", commissionPercentage: 10 }])).toEqual([{ agentId: "A", base: 60000, amount: 6000 }]);
  });

  const subSplits = [
    { agentId: "P", splitPercentage: 82, commissionMode: "OVERALL" as const, commissionPercentage: 2 },
    { agentId: "S", splitPercentage: 5, commissionMode: "COMPANY_PROFIT" as const, commissionPercentage: 10 },
  ];

  it("positive settlement: every CM agent gets commission, whoever owes whom (sub-agent ID +1 lakh)", () => {
    expect(cmTotal(100000, "SUB_AGENT", subSplits)).toEqual([{ agentId: "P", base: 100000, amount: 2000 }, { agentId: "S", base: 13000, amount: 1300 }]);
    expect(cmTotal(100000, "SUB_AGENT", [{ agentId: "V", splitPercentage: 80, commissionMode: "COMPANY_PROFIT", commissionPercentage: 10 }])).toEqual([{ agentId: "V", base: 20000, amount: 2000 }]);
  });

  it("negative settlement: no commission at all, for normal or sub-agent IDs, either mode", () => {
    expect(cmTotal(-100000, "AGENT", [{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL", commissionPercentage: 2 }, { agentId: "B", splitPercentage: 10, commissionMode: "COMPANY_PROFIT", commissionPercentage: 5 }])).toEqual([]);
    expect(cmTotal(-100000, "SUB_AGENT", subSplits)).toEqual([]);
    expect(previewCommissionTotal(-100000, "SUB_AGENT", subSplits)).toBe(0);
    expect(previewCommissionTotal(-100000, "SUB_AGENT", subSplits, "P")).toBe(0);
    expect(previewCommissionTotal(100000, "SUB_AGENT", subSplits)).toBe(3300);
    expect(previewCommissionTotal(100000, "SUB_AGENT", subSplits, "P")).toBe(2000);
  });

  it("IDs list marks agents with CM on", () => {
    expect(formatAgentSplits([{ name: "P", splitPercentage: 82, commissionMode: "OVERALL" }, { name: "S", splitPercentage: 5 }])).toBe("P 82% CM · S 5%");
  });

  it("agents without CM post nothing; preview total matches", () => {
    expect(cmTotal(100000, "AGENT", [{ agentId: "A", splitPercentage: 40 }])).toEqual([]);
    expect(previewCommissionTotal(100000, "AGENT", [{ agentId: "A", splitPercentage: 30, commissionMode: "OVERALL", commissionPercentage: 2 }, { agentId: "B", splitPercentage: 10, commissionMode: "COMPANY_PROFIT", commissionPercentage: 5 }])).toBe(5000);
    expect(previewCommissionTotal(0, "AGENT", [{ agentId: "A", splitPercentage: 30, commissionMode: "OVERALL", commissionPercentage: 2 }])).toBe(0);
  });

  it("parses, validates and compares CM per row", () => {
    const form = new FormData();
    for (const [id, pct, mode, cm] of [["A", "40", "OVERALL", "2"], ["B", "10", "", ""]]) { form.append("agentIds", id); form.append("agentSplits", pct); form.append("agentCommissionModes", mode); form.append("agentCommissionPcts", cm); }
    const parsed = parseAgentSplits(form);
    expect(parsed).toEqual({ ok: true, splits: [{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL", commissionPercentage: 2 }, { agentId: "B", splitPercentage: 10 }] });
    expect(validateAgentSplits([{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL", commissionPercentage: Number.NaN }]).ok).toBe(false);
    expect(validateAgentSplits([{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL", commissionPercentage: 101 }]).ok).toBe(false);
    expect(sameAgentList([{ agentId: "A", splitPercentage: 40 }], [{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL", commissionPercentage: 2 }])).toBe(false);
    expect(sameAgentList([{ agentId: "A", splitPercentage: 40, commissionMode: null, commissionPercentage: null }], [{ agentId: "A", splitPercentage: 40 }])).toBe(true);
    expect(commissionOf({ commissionMode: "COMPANY_PROFIT", commissionPercentage: "10.0000" })).toEqual({ mode: "COMPANY_PROFIT", percentage: 10 });
  });
});

describe("commission changes apply forward only", () => {
  it("a settlement uses the CM in force when it is posted; a later CM change does not alter it", () => {
    const t0 = new Date("2026-11-01T00:00:00Z");
    const t1 = new Date("2026-11-15T00:00:00Z");
    const history = [
      { agentId: "P", splitPercentage: 82, position: 0, effectiveFrom: t0, effectiveTo: t1, commissionMode: "OVERALL", commissionPercentage: 2 },
      { agentId: "P", splitPercentage: 82, position: 0, effectiveFrom: t1, effectiveTo: null, commissionMode: "OVERALL", commissionPercentage: 5 },
    ];
    const cm = (at: Date) => settlementCommissions(100000, agentsAt(history, at), agentSettlementPostings(100000, "SUB_AGENT", agentsAt(history, at)), "SUB_AGENT").map((row) => Number(row.amount.toString()));
    expect(cm(new Date("2026-11-10T00:00:00Z"))).toEqual([2000]);
    expect(cm(new Date("2026-11-20T00:00:00Z"))).toEqual([5000]);
    // CM switched off from t1: later settlements post none, earlier ones keep theirs.
    const off = [history[0], { ...history[1], commissionMode: null, commissionPercentage: null }];
    expect(settlementCommissions(100000, agentsAt(off, new Date("2026-11-20T00:00:00Z")), agentSettlementPostings(100000, "SUB_AGENT", agentsAt(off, new Date("2026-11-20T00:00:00Z"))), "SUB_AGENT")).toEqual([]);
  });
});

describe("commission display", () => {
  it("is blank, never 0, when a settlement has no commission", () => {
    expect(commissionCell(0)).toBe("");
    expect(commissionCell("0.00000000")).toBe("");
    expect(commissionCell(null)).toBe("");
    expect(commissionCell({ toString: () => "6300.00000000" })).toBe("6300");
  });
  it("negative settlements produce no commission rows at all", () => {
    const splits = [{ agentId: "A", splitPercentage: 40, commissionMode: "OVERALL" as const, commissionPercentage: 2 }];
    expect(settlementCommissions(-100000, splits)).toHaveLength(0);
    expect(settlementCommissions(0, splits)).toHaveLength(0);
  });
});
