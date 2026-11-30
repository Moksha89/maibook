import { describe, expect, it } from "vitest";

import { splitTotal, type AgentSplitRow } from "./identifier-agent-rows";

const row = (partial: Partial<AgentSplitRow>): AgentSplitRow => ({ agentId: "a", split: "40", cmMode: "", cmPct: "", ...partial });

describe("splitTotal", () => {
  it("rejects a 0% share unless commission is on with a valid CM %", () => {
    expect(splitTotal([row({ split: "0" })]).complete).toBe(false);
    expect(splitTotal([row({ split: "0", cmMode: "OVERALL" })]).complete).toBe(false);
    expect(splitTotal([row({ split: "0", cmMode: "OVERALL", cmPct: "2" })]).complete).toBe(true);
    expect(splitTotal([row({ split: "0", cmMode: "COMPANY_PROFIT", cmPct: "10" })]).complete).toBe(true);
    expect(splitTotal([row({ split: "40" })]).complete).toBe(true);
    expect(splitTotal([row({ split: "-1" })]).complete).toBe(false);
  });
});
