import { describe, expect, it } from "vitest";

import { identifierTypeFromPeople } from "./identifier-type";

describe("identifierTypeFromPeople", () => {
  it("defaults to AGENT when no person is selected", () => {
    expect(identifierTypeFromPeople([], [])).toBe("AGENT");
  });

  it("uses the first selected person's type", () => {
    const people = [
      { id: "a", type: "AGENT" as const },
      { id: "s", type: "SUB_AGENT" as const },
    ];
    expect(identifierTypeFromPeople(people, ["a"])).toBe("AGENT");
    expect(identifierTypeFromPeople(people, ["s"])).toBe("SUB_AGENT");
    expect(identifierTypeFromPeople(people, ["s", "a"])).toBe("SUB_AGENT");
    expect(identifierTypeFromPeople(people, ["a", "s"])).toBe("AGENT");
  });
});
