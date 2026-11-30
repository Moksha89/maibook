import { describe, expect, it } from "vitest";

import { columnKind, parseDateText, parseNumberText, sortedOrder } from "./table-sort";

describe("table sort", () => {
  it("parses app dates and numbers", () => {
    expect(parseDateText("17th NOV 2026 22:15")).toBe(Date.UTC(2026, 10, 17, 22, 15));
    expect(parseDateText("1st DEC 2026")).toBe(Date.UTC(2026, 11, 1));
    expect(parseNumberText("1,23,456")).toBe(123456);
    expect(parseNumberText("−8,000")).toBe(-8000);
    expect(parseNumberText("82%")).toBe(82);
    expect(parseNumberText("E2E-1")).toBeNull();
  });
  it("detects column kinds", () => {
    expect(columnKind(["17th NOV 2026 22:15", "2nd DEC 2026 09:00", ""])).toBe("date");
    expect(columnKind(["1,000", "-50", "-"])).toBe("number");
    expect(columnKind(["UPENDRA", "pv", "10"])).toBe("text");
  });
  it("text is case-insensitive with natural number order", () => {
    const texts = ["id10", "ID2", "alpha", "Beta"];
    expect(sortedOrder(texts, "asc").map((i) => texts[i])).toEqual(["alpha", "Beta", "ID2", "id10"]);
    expect(sortedOrder(texts, "desc").map((i) => texts[i])).toEqual(["id10", "ID2", "Beta", "alpha"]);
  });
  it("numbers numeric, dates by date, empties last", () => {
    const numbers = ["1,000", "-50", "", "200"];
    expect(sortedOrder(numbers, "asc").map((i) => numbers[i])).toEqual(["-50", "200", "1,000", ""]);
    expect(sortedOrder(numbers, "desc").map((i) => numbers[i])).toEqual(["1,000", "200", "-50", ""]);
    const dates = ["2nd DEC 2026 09:00", "17th NOV 2026 22:15", "17th NOV 2026 08:00"];
    expect(sortedOrder(dates, "asc").map((i) => dates[i])).toEqual(["17th NOV 2026 08:00", "17th NOV 2026 22:15", "2nd DEC 2026 09:00"]);
  });
});
