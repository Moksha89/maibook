import { describe, expect, it } from "vitest";

import { companyInterface, companyTypeLabel, filteredRunningBalances, sidebarAgentRows } from "./company-type";

const agents = [{ id: "a1", name: "UPENDRA" }, { id: "a2", name: "PV" }];
const assignments = [{ agentId: "a1", identifierId: "i2", identifierName: "UPENDRAVL25" }, { agentId: "a1", identifierId: "i1", identifierName: "UPENDRAGL25" }, { agentId: "a1", identifierId: "i1", identifierName: "UPENDRAGL25" }];

describe("company type", () => {
  it("labels", () => { expect(companyTypeLabel("SELF")).toBe("Self"); expect(companyTypeLabel("WHATSAPP")).toBe("WhatsApp"); });
  it("both types use the standard interface for now", () => { expect(companyInterface("SELF")).toBe("standard"); expect(companyInterface("WHATSAPP")).toBe("standard"); });
  it("WhatsApp sidebar is unchanged: names only", () => {
    expect(sidebarAgentRows("WHATSAPP", agents, assignments).map((row) => row.label)).toEqual(["UPENDRA", "PV"]);
  });
  it("Self sidebar: one row per agent-ID pair with the ID name; plain name when no ID", () => {
    expect(sidebarAgentRows("SELF", agents, assignments).map((row) => row.label)).toEqual(["UPENDRA (UPENDRAGL25)", "UPENDRA (UPENDRAVL25)", "PV"]);
  });
  it("Self rows are tied to their ID", () => {
    expect(sidebarAgentRows("SELF", agents, assignments).map((row) => row.identifierId)).toEqual(["i1", "i2", null]);
  });
  it("running balance over filtered lines only", () => {
    const { byLine, closing } = filteredRunningBalances([{ id: "x", openingBalance: 500, closingBalance: 300 }, { id: "y", openingBalance: 999, closingBalance: 1099, deleted: true }, { id: "z", openingBalance: 300, closingBalance: 350 }]);
    expect(byLine.get("x")).toEqual({ opening: 0, closing: -200 });
    expect(byLine.get("z")).toEqual({ opening: -200, closing: -150 });
    expect(closing).toBe(-150);
  });

  describe("Self: ID unassigned / moved to another agent", () => {
    // Live repro (BASTHI777): BST77701 moved PV -> COMP; PV still holds BST77702 and has an old settlement on BST77701.
    const people = [{ id: "pv", name: "PV" }, { id: "comp", name: "COMP" }];
    const moved = [
      { agentId: "pv", identifierId: "b1", identifierName: "BST77701", open: false },
      { agentId: "comp", identifierId: "b1", identifierName: "BST77701", open: true },
      { agentId: "pv", identifierId: "b2", identifierName: "BST77702", open: true },
    ];
    it("keeps the ID on the old agent's sidebar (it used to vanish) as PV [BST77701], with no new-holder name, below every held ID", () => {
      const rows = sidebarAgentRows("SELF", people, moved);
      expect(rows.map((row) => row.label)).toEqual(["PV (BST77702)", "COMP (BST77701)", "PV [BST77701]"]);
      expect(rows.map((row) => row.unassigned)).toEqual([false, false, true]);
      expect(rows[2]).toEqual({ key: "pv:b1", agentId: "pv", identifierId: "b1", label: "PV [BST77701]", agentName: "PV", identifierName: "BST77701", unassigned: true });
      expect(rows.some((row) => row.label.includes("COMP") && row.agentId === "pv")).toBe(false);
    });
    it("unassigned rows go to the bottom, keeping their order inside each group", () => {
      const rows = sidebarAgentRows("SELF", [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }], [
        { agentId: "a", identifierId: "x2", identifierName: "X2", open: false },
        { agentId: "a", identifierId: "x1", identifierName: "X1", open: true },
        { agentId: "b", identifierId: "y1", identifierName: "Y1", open: false },
        { agentId: "c", identifierId: "z1", identifierName: "Z1", open: true },
      ]);
      expect(rows.map((row) => row.label)).toEqual(["A (X1)", "C (Z1)", "A [X2]", "B [Y1]"]);
    });
    it("unassigned with nobody new: still listed, at the bottom", () => {
      const rows = sidebarAgentRows("SELF", people, [{ agentId: "pv", identifierId: "b1", identifierName: "BST77701", open: false }]);
      expect(rows.map((row) => [row.label, row.unassigned])).toEqual([["COMP", false], ["PV [BST77701]", true]]);
    });
    it("an agent re-assigned to the same ID is shown normally", () => {
      const rows = sidebarAgentRows("SELF", people, [{ agentId: "pv", identifierId: "b1", identifierName: "BST77701", open: false }, { agentId: "pv", identifierId: "b1", identifierName: "BST77701", open: true }]);
      expect(rows[0]).toMatchObject({ label: "PV (BST77701)", unassigned: false });
    });
    it("rows without an open flag count as current (unchanged behaviour)", () => {
      expect(sidebarAgentRows("SELF", agents, assignments).every((row) => !row.unassigned)).toBe(true);
    });
    it("WhatsApp ignores history", () => {
      expect(sidebarAgentRows("WHATSAPP", people, moved).map((row) => [row.label, row.unassigned])).toEqual([["PV", false], ["COMP", false]]);
    });
  });
});
