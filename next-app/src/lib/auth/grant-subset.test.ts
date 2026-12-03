import { describe, expect, it } from "vitest";

import { creatorCompanyAccess, levelBeyond, toggleKeysBeyond } from "./grant-subset";

const keys = ["a_view", "a_create", "a_delete"] as const;
const set = (view: boolean, create: boolean, del: boolean) => ({ a_view: view, a_create: create, a_delete: del });

describe("grant subset rules", () => {
  it("accepts a request the actor fully holds", () => {
    expect(toggleKeysBeyond(keys, set(true, false, false), null, set(true, true, true))).toEqual([]);
    expect(toggleKeysBeyond(keys, set(true, true, false), null, set(true, true, false))).toEqual([]);
  });
  it("lists toggles the actor does not hold", () => {
    expect(toggleKeysBeyond(keys, set(true, true, true), null, set(true, false, false))).toEqual(["a_create", "a_delete"]);
  });
  it("ignores toggles the target already had (an update that leaves them alone)", () => {
    expect(toggleKeysBeyond(keys, set(true, true, false), set(true, true, false), set(true, false, false))).toEqual([]);
    expect(toggleKeysBeyond(keys, set(true, true, true), set(true, true, false), set(true, false, false))).toEqual(["a_delete"]);
  });
  it("only lets an actor with FULL level hand out FULL", () => {
    expect(levelBeyond("FULL", "READ", null)).toBe(true);
    expect(levelBeyond("FULL", "FULL", null)).toBe(false);
    expect(levelBeyond("READ", "READ", null)).toBe(false);
    expect(levelBeyond("FULL", "READ", "FULL")).toBe(false);
  });
});

describe("creator company access", () => {
  it("gives a non-SuperAdmin creator a FULL grant on the new company", () => {
    expect(creatorCompanyAccess("u1", false)).toEqual({ create: { userId: "u1", level: "FULL" } });
  });
  it("adds nothing for a SuperAdmin (they see every company)", () => {
    expect(creatorCompanyAccess("u1", true)).toBeUndefined();
  });
});
