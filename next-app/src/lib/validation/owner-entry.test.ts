import { describe, expect, it } from "vitest";
import { ownerEntrySchema, updateOwnerEntrySchema } from "./owner-entry";

const ownerId = "11111111-1111-4111-8111-111111111111";
const entryId = "33333333-3333-4333-8333-333333333333";

describe("owner manual entry validation", () => {
  it("accepts a paid entry without date or time so the form can omit those fields", () => {
    const parsed = ownerEntrySchema.safeParse({ ownerId, direction: "PAID", amount: "10", remarks: "desk" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.entryDate).toBeUndefined();
      expect(parsed.data.entryTime).toBeUndefined();
      expect(parsed.data.remarks).toBe("DESK");
    }
  });

  it("accepts FormData null for entryDate and entryTime", () => {
    const parsed = ownerEntrySchema.safeParse({
      ownerId,
      direction: "RECEIVED",
      amount: "2",
      remarks: "",
      entryDate: null,
      entryTime: null,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.entryDate).toBeUndefined();
      expect(parsed.data.entryTime).toBeUndefined();
    }
  });

  it("still accepts an explicit date and time", () => {
    const parsed = ownerEntrySchema.safeParse({
      ownerId,
      direction: "PAID",
      amount: "5",
      remarks: "x",
      entryDate: "2026-11-30",
      entryTime: "18:41",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.entryDate).toBe("2026-11-30");
      expect(parsed.data.entryTime).toBe("18:41");
    }
  });

  it("accepts a missing date and time on edit", () => {
    const parsed = updateOwnerEntrySchema.safeParse({
      entryId,
      ownerId,
      direction: "PAID",
      amount: "8",
      remarks: "keep",
      entryDate: null,
      entryTime: null,
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.entryDate).toBeUndefined();
      expect(parsed.data.entryTime).toBeUndefined();
    }
  });
});
