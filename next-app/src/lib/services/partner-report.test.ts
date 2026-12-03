import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/services/whatsapp-providers", () => ({ linkedDeviceProvider: () => null, cloudProvider: () => null }));

import { PARTNER_COLUMNS, partnerCaption, partnerCardRows, partnerCsv, partnerSendRows } from "./partner-report";
import { PARTNER_LAYOUT, renderAgentLedgerPng } from "./report-render";

const row = (i: number, share: number, balance: number) => ({ date: new Date(Date.UTC(2026, 11, 1 + (i % 28))), createdAt: new Date(), companyName: "E2E-CO", idValue: `ID${i}`, remarks: i === 0 ? "=cmd()" : "x", amount: 100 + i, ownerShare: share, balance });

describe("partner report files", () => {
  const rows = Array.from({ length: 25 }, (_, i) => row(i, i % 2 ? -10 : 10, 5 - i));
  it("WhatsApp sends carry the newest 20 rows; downloads keep every row", () => {
    expect(partnerSendRows(rows)).toHaveLength(20);
    expect(partnerSendRows(rows)[0]).toBe(rows[0]);
    expect(partnerSendRows(rows, false)).toHaveLength(25);
  });
  it("caption: bold partner name, blank line, bold balance direction", () => {
    expect(partnerCaption("E2E PARTNER", -1500)).toBe("*E2E PARTNER*\n\n*You'll receive 1,500*");
    expect(partnerCaption("E2E PARTNER", 200)).toBe("*E2E PARTNER*\n\n*you have to pay 200*");
    expect(partnerCaption("E2E PARTNER", 0)).toBe("*E2E PARTNER*\n\n*Balance 0*");
  });
  it("card rows use the page columns; negative share rows are pink", () => {
    const [first, second] = partnerCardRows(rows);
    expect(first!.cells).toHaveLength(PARTNER_COLUMNS.length);
    expect(first!.debit).toBe(false);
    expect(second!.debit).toBe(true);
  });
  it("CSV is plain, has the page header and neutralises formulas", () => {
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(partnerCsv(rows.slice(0, 2)));
    expect(text.split("\r\n")[0]).toBe('\uFEFF"Date","Company","ID","Remarks","Amount","Partner share","Balance"');
    expect(text).toContain("\"'=cmd()\"");
  });
  it("renders the coloured card PNG with the partner layout", async () => {
    const png = await renderAgentLedgerPng({ title: "E2E PARTNER entries", closingBalance: -5, closingLabel: "-5", columns: [...PARTNER_COLUMNS], rows: partnerCardRows(partnerSendRows(rows)), layout: PARTNER_LAYOUT });
    expect(png.subarray(1, 4).toString()).toBe("PNG");
  });
});
