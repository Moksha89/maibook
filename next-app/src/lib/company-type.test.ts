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
});
