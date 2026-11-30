import { describe, expect, it } from "vitest";

import { SETTING_COLORS, selfAgentIdCell, settingBalanceSides, settingReportCsv, settingReportSvg } from "./company-setting-report";

describe("company settling report", () => {
  const sides = settingBalanceSides([
    { name: "vinayaka", balance: 1200.6 }, { name: "Arjun", balance: 500 }, { name: "Zed", balance: -300.4 },
    { name: "bala", balance: -1400 }, { name: "Nil", balance: 0.3 },
  ]);
  it("splits positives left and negatives right, sorted by name, whole numbers, zeros dropped", () => {
    expect(sides.left).toEqual([{ name: "Arjun", balance: 500 }, { name: "vinayaka", balance: 1201 }]);
    expect(sides.right).toEqual([{ name: "bala", balance: -1400 }, { name: "Zed", balance: -300 }]);
    expect(sides.leftTotal).toBe(1701);
    expect(sides.rightTotal).toBe(-1700);
  });
  const report = { title: "VH Settling Report", date: "2026-11-30", sides, settlements: { columns: ["Date", "ID"], rows: [["30th NOV 2026 10:00", "E2E-1"]] } };
  it("CSV pairs both sides with totals, then settlements", () => {
    const csv = settingReportCsv(report).replace("\uFEFF", "").split("\r\n");
    expect(csv[3]).toBe('"Partner Name","Total Balance","Partner Name","Total Balance"');
    expect(csv[4]).toBe('"Arjun","500","bala","-1400"');
    expect(csv[6]).toBe('"Total","1701","Total","-1700"');
    expect(csv.at(-1)).toBe('"30th NOV 2026 10:00","E2E-1"');
  });

  it("CSV neutralises spreadsheet formulas in names", () => {
    const csv = settingReportCsv({ ...report, sides: { ...report.sides, left: [{ name: "=HYPERLINK(\"x\")", balance: 1 }, { name: "+1+2", balance: 2 }, { name: "@SUM(A1)", balance: 3 }, { name: "-2+3", balance: 4 }] } });
    expect(csv).toContain('"\'=HYPERLINK(""x"")"');
    expect(csv).toContain('"\'+1+2"');
    expect(csv).toContain('"\'@SUM(A1)"');
    expect(csv).toContain('"\'-2+3"');
  });
  it("PNG/SVG uses the sample row colours and the violet / light-red totals", () => {
    const svg = settingReportSvg(report);
    for (const colour of [SETTING_COLORS.positiveRow, SETTING_COLORS.negativeRow, SETTING_COLORS.positiveTotal, SETTING_COLORS.negativeTotal]) expect(svg).toContain(colour);
    expect(svg).toContain("Date: 2026-11-30");
  });

  describe("Self company: Agent [ID] cell", () => {
    it("names the agent stored on the entry with the ID in brackets, no new-holder name", () => {
      expect(selfAgentIdCell("PV", "BST77701")).toBe("PV [BST77701]");
      expect(selfAgentIdCell("COMP", "BST77701")).toBe("COMP [BST77701]");
    });
    it("CSV carries the label through csvCell", () => {
      const csv = settingReportCsv({ ...report, settlements: { columns: ["Date", "Agent [ID]"], rows: [["30th NOV 2026 10:00", "PV [BST77701]"], ["x", "=EVIL [ID]"]] } });
      expect(csv).toContain('"Date","Agent [ID]"');
      expect(csv).toContain('"PV [BST77701]"');
      expect(csv).not.toContain("→");
      expect(csv).toContain('"\'=EVIL [ID]"');
    });
  });
});
