import { describe, expect, it } from "vitest";

import { mayOpenPage, pagePermissionsFor } from "./route-guards";

describe("route guards", () => {
  it("maps module paths to their page permission", () => {
    expect(pagePermissionsFor("/users")).toEqual(["users.read", "users.create", "users.update"]);
    expect(pagePermissionsFor("/users/123")).toEqual(["users.read", "users.create", "users.update"]);
    expect(pagePermissionsFor("/sites/abc")).toEqual(["uplines.read", "sites.read"]);
    expect(pagePermissionsFor("/upline-groups/abc")).toEqual(["uplines.read", "upline_groups.read"]);
    // The lists also open for the create-only rights.
    expect(pagePermissionsFor("/sites")).toEqual(["uplines.read", "sites.read", "sites.create"]);
    expect(pagePermissionsFor("/upline-groups")).toEqual(["uplines.read", "upline_groups.read", "upline_groups.create"]);
    expect(mayOpenPage("/sites", ["sites.create"])).toBe(true);
    expect(mayOpenPage("/sites/abc", ["sites.create"])).toBe(false);
    expect(mayOpenPage("/upline-groups", ["upline_groups.create"])).toBe(true);
    expect(mayOpenPage("/sites", ["upline_groups.create"])).toBe(false);
    expect(pagePermissionsFor("/database")).toEqual(["database.read"]);
  });
  it("leaves unknown or public paths unguarded", () => {
    expect(pagePermissionsFor("/profile")).toBeNull();
    expect(pagePermissionsFor("/")).toBeNull();
    expect(pagePermissionsFor(null)).toBeNull();
    expect(pagePermissionsFor("/constructor")).toBeNull();
  });
  it("opens a page only with a matching permission", () => {
    expect(mayOpenPage("/users", ["users.read"])).toBe(true);
    expect(mayOpenPage("/users", ["users.create"])).toBe(true);
    expect(mayOpenPage("/sites/abc", ["sites.read"])).toBe(true);
    expect(mayOpenPage("/users", ["agents.read"])).toBe(false);
    expect(mayOpenPage("/profile", [])).toBe(true);
  });
  it("opens expenses with read or delete alone", () => {
    expect(mayOpenPage("/expenses", ["expenses.delete"])).toBe(true);
    expect(mayOpenPage("/expenses/x", ["expenses.read"])).toBe(true);
    expect(mayOpenPage("/expenses", ["expenses.create"])).toBe(false);
  });
});
