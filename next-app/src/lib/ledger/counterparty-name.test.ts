import { describe, expect, it } from "vitest";

import { ledgerCounterpartyName } from "./counterparty-name";

const upendra = { id: "line-u", agentId: "agent-u", agent: { name: "UPENDRA" } };
const prasanna = { id: "line-p", agentId: "agent-p", agent: { name: "PRASANNA" } };
const company = { id: "line-c", agentId: null, agent: null };
const otherAgent = { id: "line-t", agentId: "agent-t", agent: { name: "RAM" } };

describe("ledgerCounterpartyName", () => {
  it("shows only Company on a multi-agent settlement, not the co-agent", () => {
    const siblings = [upendra, prasanna, company];
    expect(ledgerCounterpartyName(upendra, siblings, "SETTLEMENT")).toBe("Company");
    expect(ledgerCounterpartyName(prasanna, siblings, "SETTLEMENT")).toBe("Company");
  });

  it("still shows Company on a single-agent settlement", () => {
    expect(ledgerCounterpartyName(upendra, [upendra, company], "SETTLEMENT")).toBe("Company");
  });

  it("shows the other agent on a transfer", () => {
    expect(ledgerCounterpartyName(upendra, [upendra, otherAgent], "TRANSACTION")).toBe("RAM");
  });
});
