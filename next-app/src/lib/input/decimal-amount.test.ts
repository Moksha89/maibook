import { describe, expect, it } from "vitest";
import { isDecimalAmountKey, sanitizeDecimalAmount } from "./decimal-amount";

describe("sanitizeDecimalAmount", () => {
  it("keeps digits and a single decimal point", () => {
    expect(sanitizeDecimalAmount("12.50")).toBe("12.50");
    expect(sanitizeDecimalAmount("12.5.0")).toBe("12.50");
    expect(sanitizeDecimalAmount("1,200.50")).toBe("1200.50");
    expect(sanitizeDecimalAmount("abc12.3def")).toBe("12.3");
    expect(sanitizeDecimalAmount("  4 5 ")).toBe("45");
  });

  it("allows a leading minus when negatives are supported", () => {
    expect(sanitizeDecimalAmount("-12.5")).toBe("-12.5");
    expect(sanitizeDecimalAmount("--12")).toBe("-12");
    expect(sanitizeDecimalAmount("12-5")).toBe("125");
    expect(sanitizeDecimalAmount("-")).toBe("-");
  });

  it("strips a minus when negatives are not allowed", () => {
    expect(sanitizeDecimalAmount("-12.5", false)).toBe("12.5");
    expect(sanitizeDecimalAmount("-", false)).toBe("");
  });

  it("sanitizes pasted text that mixes letters and numbers", () => {
    expect(sanitizeDecimalAmount("Pay Rs 1,400.75 now")).toBe("1400.75");
    expect(sanitizeDecimalAmount("e2E+10")).toBe("210");
  });
});

describe("isDecimalAmountKey", () => {
  const key = (value: string, extras: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) =>
    isDecimalAmountKey({ key: value, ctrlKey: false, metaKey: false, altKey: false, ...extras });

  it("allows digits, a decimal point, a minus, and editing keys", () => {
    expect(key("7")).toBe(true);
    expect(key(".")).toBe(true);
    expect(key("-")).toBe(true);
    expect(key("Backspace")).toBe(true);
    expect(key("a", { ctrlKey: true })).toBe(true);
  });

  it("blocks letters and other symbols", () => {
    expect(key("a")).toBe(false);
    expect(key("e")).toBe(false);
    expect(key("+")).toBe(false);
    expect(key(",")).toBe(false);
    expect(key("$")).toBe(false);
    expect(isDecimalAmountKey({ key: "-", ctrlKey: false, metaKey: false, altKey: false }, false)).toBe(false);
  });
});
