import { describe, expect, it } from "vitest";

import { commissionRemark, settlementRemark } from "./settlement-remarks";

describe("settlementRemark", () => {
  it("uses exactly 'Settlement <ID>' when no remark is given, for single and multi sub-agent IDs alike", () => {
    expect(settlementRemark(undefined, "E2EM199")).toBe("Settlement E2EM199");
    expect(settlementRemark("", "E2E-MULTISUB")).toBe("Settlement E2E-MULTISUB");
    expect(settlementRemark("   ", "UPENDRAVL")).toBe("Settlement UPENDRAVL");
    expect(settlementRemark(null, "E2EM199")).not.toMatch(/multi|sub-agent/i);
  });

  it("a custom remark fully replaces the default (no prefix or suffix); clearing it restores the default", () => {
    expect(settlementRemark(" PAID IN CASH ", "UPENDRAVL")).toBe("PAID IN CASH");
    expect(settlementRemark("PAID IN CASH", "UPENDRAVL")).not.toContain("Settlement");
    expect(settlementRemark("", "UPENDRAVL")).toBe("Settlement UPENDRAVL");
  });
});

describe("commissionRemark", () => {
  it("labels the commission entry with the ID name", () => {
    expect(commissionRemark("E2E-CM1")).toBe("Commission E2E-CM1");
  });
});
