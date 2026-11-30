import { describe, expect, it } from "vitest";
import { applyPartnerTransfer, includePartnerShareRow, partnerBalanceDue, partnerEntryShare, partnerPaymentShare, partnerRunningBalances, partnerTransferEnds, partnerTransferSide, partnerTransferView } from "./partner-entries";

describe("partner payments", () => {
  it("reduces what the company owes when we pay the partner", () => {
    expect(partnerPaymentShare("PAID", 10000)).toBe(10000);
    expect(partnerBalanceDue(-27440, [{ direction: "PAID", amount: 10000 }])).toBe(-17440);
  });

  it("increases what the company owes when the partner pays us, and reduces what they owe when the balance is positive", () => {
    expect(partnerPaymentShare("RECEIVED", 5000)).toBe(-5000);
    expect(partnerBalanceDue(-27440, [{ direction: "RECEIVED", amount: 5000 }])).toBe(-32440);
    expect(partnerBalanceDue(10000, [{ direction: "RECEIVED", amount: 4000 }])).toBe(6000);
  });

  it("builds a running balance from oldest entry to newest", () => {
    const rows = partnerRunningBalances([
      { id: "s1", ownerShare: -27440 },
      { id: "p1", ownerShare: 10000 },
      { id: "p2", ownerShare: -5000 },
    ]);
    expect(rows.map((row) => row.balance)).toEqual([-27440, -17440, -22440]);
  });
});

describe("includePartnerShareRow", () => {
  it("keeps settlements and expenses only when the partner held a share at posting time", () => {
    expect(includePartnerShareRow(0)).toBe(false);
    expect(includePartnerShareRow(40)).toBe(true);
    expect(includePartnerShareRow(20)).toBe(true);
  });
});

describe("internal transfers", () => {
  it("moves balance from one partner to another and leaves the combined total unchanged", () => {
    const beforeFrom = -27440;
    const beforeTo = -30580;
    const result = applyPartnerTransfer(beforeFrom, beforeTo, 10000);
    expect(result).toEqual({ fromBalance: -37440, toBalance: -20580 });
    expect(result.fromBalance + result.toBalance).toBe(beforeFrom + beforeTo);
    expect(partnerEntryShare("TRANSFER_OUT", 10000)).toBe(-10000);
    expect(partnerEntryShare("TRANSFER_IN", 10000)).toBe(10000);
  });

  it("allows a transfer larger than the from partner's balance and may flip the sign", () => {
    const beforeFrom = -5000;
    const beforeTo = -30580;
    const result = applyPartnerTransfer(beforeFrom, beforeTo, 10000);
    expect(result).toEqual({ fromBalance: -15000, toBalance: -20580 });
    expect(result.fromBalance + result.toBalance).toBe(beforeFrom + beforeTo);
    expect(applyPartnerTransfer(2000, -8000, 50000)).toEqual({ fromBalance: -48000, toBalance: 42000 });
  });

  it("tags each partner's own row as Outbound or Inbound and names the other partner", () => {
    expect(partnerTransferSide("TRANSFER_OUT")).toBe("OUTBOUND");
    expect(partnerTransferSide("TRANSFER_IN")).toBe("INBOUND");
    expect(partnerTransferEnds("partner-a", "partner-b", "OUTBOUND")).toEqual({ fromOwnerId: "partner-a", toOwnerId: "partner-b" });
    expect(partnerTransferEnds("partner-a", "partner-b", "INBOUND")).toEqual({ fromOwnerId: "partner-b", toOwnerId: "partner-a" });
    expect(partnerTransferView("TRANSFER_OUT", "LEE")).toEqual({ side: "OUTBOUND", tag: "OUTBOUND", counterpartyLabel: "To LEE" });
    expect(partnerTransferView("TRANSFER_IN", "LEE")).toEqual({ side: "INBOUND", tag: "INBOUND", counterpartyLabel: "From LEE" });
  });

  it("keeps each partner's running balance on their own entry only, with no double count", () => {
    const amount = 10000;
    const aRows = partnerRunningBalances([{ id: "a-out", ownerShare: partnerEntryShare("TRANSFER_OUT", amount) }]);
    const bRows = partnerRunningBalances([{ id: "b-in", ownerShare: partnerEntryShare("TRANSFER_IN", amount) }]);
    expect(aRows).toEqual([{ id: "a-out", ownerShare: -10000, balance: -10000 }]);
    expect(bRows).toEqual([{ id: "b-in", ownerShare: 10000, balance: 10000 }]);
    const aBalance = partnerBalanceDue(-27440, [{ direction: "TRANSFER_OUT", amount }]);
    const bBalance = partnerBalanceDue(-30580, [{ direction: "TRANSFER_IN", amount }]);
    expect(aBalance).toBe(-37440);
    expect(bBalance).toBe(-20580);
    expect(aBalance + bBalance).toBe(-27440 + -30580);
    const doubled = partnerRunningBalances([
      { id: "a-out", ownerShare: partnerEntryShare("TRANSFER_OUT", amount) },
      { id: "b-in", ownerShare: partnerEntryShare("TRANSFER_IN", amount) },
    ]);
    expect(doubled.at(-1)?.balance).toBe(0);
  });

  it("leaves Paid and Received signs unchanged when mixed with a transfer", () => {
    // Live shape: XXX paid 10000, received 5000, sent 50000 outbound.
    expect(partnerBalanceDue(0, [
      { direction: "PAID", amount: 10000 },
      { direction: "RECEIVED", amount: 5000 },
      { direction: "TRANSFER_OUT", amount: 50000 },
    ])).toBe(-45000);
    expect(partnerBalanceDue(0, [{ direction: "TRANSFER_IN", amount: 50000 }])).toBe(50000);
  });
});
