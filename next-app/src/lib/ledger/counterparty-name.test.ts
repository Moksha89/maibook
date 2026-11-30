import { describe, expect, it } from "vitest";

import { isSettlementEntry, ledgerCounterpartyName } from "./counterparty-name";

const upendra = { id: "line-u", agentId: "agent-u", agent: { name: "UPENDRA" } };
const prasanna = { id: "line-p", agentId: "agent-p", agent: { name: "PRASANNA" } };
const prasannaNoId = { id: "line-p", agentId: null, agent: { name: "PRASANNA" } };
const company = { id: "line-c", agentId: null, agent: null };
const otherAgent = { id: "line-t", agentId: "agent-t", agent: { name: "RAM" } };

describe("ledgerCounterpartyName", () => {
  it("shows only the word Company on a multi-agent settlement, never a company or partner name", () => {
    const siblings = [upendra, prasanna, company];
    expect(ledgerCounterpartyName(upendra, siblings, "SETTLEMENT", "AH AGENT")).toBe("Company");
    expect(ledgerCounterpartyName(prasanna, siblings, "SETTLEMENT", "AH AGENT")).toBe("Company");
    expect(ledgerCounterpartyName(company, siblings, "SETTLEMENT", "AH AGENT")).toBe("Company");
    expect(ledgerCounterpartyName(upendra, siblings, "SETTLEMENT", "AH AGENT")).not.toMatch(/AH AGENT|UPENDRA|PRASANNA/i);
    expect(ledgerCounterpartyName(prasanna, siblings, "SETTLEMENT", "AH AGENT")).not.toMatch(/AH AGENT|UPENDRA|PRASANNA/i);
  });

  it("still shows only Company if a co-agent sibling is missing agentId (the 20261130a failure mode)", () => {
    const siblings = [upendra, prasannaNoId, company];
    expect(ledgerCounterpartyName(upendra, siblings, "SETTLEMENT", "AH AGENT")).toBe("Company");
    expect(ledgerCounterpartyName(upendra, siblings, "SETTLEMENT", "AH AGENT")).not.toContain("PRASANNA");
    expect(ledgerCounterpartyName(upendra, siblings, "SETTLEMENT", "AH AGENT")).not.toContain("AH AGENT");
  });

  it("treats sourceEntity Settlement as a settlement even if entryType is unexpected", () => {
    expect(isSettlementEntry("TRANSACTION", "Settlement")).toBe(true);
    expect(ledgerCounterpartyName(upendra, [upendra, prasanna, company], "TRANSACTION", "AH AGENT", "Settlement")).toBe("Company");
  });

  it("shows only the word Company on a single-agent settlement", () => {
    expect(ledgerCounterpartyName(upendra, [upendra, company], "SETTLEMENT", "AH AGENT")).toBe("Company");
  });

  it("shows Company when no company name is provided", () => {
    expect(ledgerCounterpartyName(upendra, [upendra, prasanna, company], "SETTLEMENT")).toBe("Company");
  });

  it("shows the other agent on a transfer", () => {
    expect(ledgerCounterpartyName(upendra, [upendra, otherAgent], "TRANSACTION", "AH AGENT")).toBe("RAM");
  });
});
