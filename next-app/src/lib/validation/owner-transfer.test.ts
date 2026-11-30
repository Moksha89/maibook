import { describe, expect, it } from "vitest";
import { transferSchema, updateTransferSchema } from "./owner-transfer";

const fromOwnerId = "11111111-1111-4111-8111-111111111111";
const toOwnerId = "22222222-2222-4222-8222-222222222222";
const entryId = "33333333-3333-4333-8333-333333333333";
const ids = { fromOwnerId, toOwnerId };

describe("owner transfer validation", () => {
  it("accepts a valid amount for create, including when remarks are blank", () => {
    const parsed = transferSchema.safeParse({ ...ids, amount: "10000", remarks: "" });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.amount).toBe(10000);
      expect(parsed.data.remarks).toBeNull();
    }
  });

  it("accepts blank, missing or null remarks and stores null", () => {
    for (const remarks of ["", "   ", null, undefined]) {
      const parsed = transferSchema.safeParse({ ...ids, amount: "250", remarks });
      expect(parsed.success).toBe(true);
      if (parsed.success) expect(parsed.data.remarks).toBeNull();
    }
    const missing = transferSchema.safeParse({ ...ids, amount: "250" });
    expect(missing.success).toBe(true);
    if (missing.success) expect(missing.data.remarks).toBeNull();
  });

  it("keeps typed remarks in capitals", () => {
    const parsed = transferSchema.safeParse({ ...ids, amount: "1", remarks: "  office desk  " });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.remarks).toBe("OFFICE DESK");
  });

  it("accepts a missing entryDate from FormData (null) so the form can omit the date field", () => {
    const parsed = transferSchema.safeParse({ ...ids, amount: "100", remarks: null, entryDate: null, entryTime: null });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.entryDate).toBeUndefined();
      expect(parsed.data.entryTime).toBeUndefined();
      expect(parsed.data.remarks).toBeNull();
    }
  });

  it("accepts the same blank remarks on edit", () => {
    const parsed = updateTransferSchema.safeParse({ entryId, ...ids, amount: "75", remarks: "", entryDate: null });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.remarks).toBeNull();
  });
});
