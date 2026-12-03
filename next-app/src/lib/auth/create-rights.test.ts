import { describe, expect, it } from "vitest";

import { applyCreateRights, createIsScoped, createRightsFromForm, createRightState, grantedCreateRights, newlyGrantedCreateRights, withAccessRequired, CREATE_RIGHT_KEYS, type CreateRightKey } from "./create-rights";

const form = (...keys: string[]) => { const data = new FormData(); for (const key of keys) data.append("createRights", key); return data; };
const none = new Set<string>();
const set = (...keys: CreateRightKey[]) => new Set<CreateRightKey>(keys);

describe("create rights", () => {
  it("reads only known keys from the form, and drops create/manage of sites or groups when access is off", () => {
    expect([...createRightsFromForm(form("companies.create", "sites.create", "users.delete", "upline_groups.create"))].sort()).toEqual(["companies.create", "sites.create", "upline_groups.create"]);
    expect([...withAccessRequired(createRightsFromForm(form("companies.create", "sites.create", "users.delete", "upline_groups.create")))].sort()).toEqual(["companies.create"]);
    expect([...createRightsFromForm(form("sites.read", "sites.create", "upline_groups.read", "upline_groups.create"))].sort()).toEqual(["sites.create", "sites.read", "upline_groups.create", "upline_groups.read"].sort());
    expect(createRightsFromForm(new FormData()).size).toBe(0);
  });

  it("a ticked right the role lacks becomes a personal GRANT, replacing a DENY", () => {
    expect(applyCreateRights([], set("sites.read", "sites.create"), none).sort((a, b) => a.key.localeCompare(b.key))).toEqual([{ key: "sites.create", effect: "GRANT" }, { key: "sites.read", effect: "GRANT" }]);
    expect(applyCreateRights([{ key: "sites.create", effect: "DENY" }], set("sites.read", "sites.create"), none).sort((a, b) => a.key.localeCompare(b.key))).toEqual([{ key: "sites.create", effect: "GRANT" }, { key: "sites.read", effect: "GRANT" }]);
  });

  it("a ticked right the role already has stores nothing and clears a DENY", () => {
    expect(applyCreateRights([{ key: "companies.create", effect: "DENY" }], set("companies.create"), new Set(["companies.create"]))).toEqual([]);
  });

  it("unticking removes a stored GRANT but keeps a DENY and other keys", () => {
    const stored = [{ key: "sites.create", effect: "GRANT" as const }, { key: "companies.create", effect: "DENY" as const }, { key: "entries.read", effect: "GRANT" as const }];
    expect(applyCreateRights(stored, set(), none).sort((a, b) => a.key.localeCompare(b.key))).toEqual([{ key: "companies.create", effect: "DENY" }, { key: "entries.read", effect: "GRANT" }]);
  });

  it("with nothing stored and nothing ticked, existing users are unaffected (defaults off)", () => {
    expect(applyCreateRights([], set(), none)).toEqual([]);
    expect(grantedCreateRights([]).size).toBe(0);
    for (const key of CREATE_RIGHT_KEYS) expect(createRightState(key, false, [], false)).toBe("off");
  });

  it("keeps a DENY that is only stored (Edit form rewrite) and a module override set in the same save", () => {
    const previous = [{ key: "sites.create", effect: "DENY" as const }];
    expect(applyCreateRights([], set(), none, previous)).toEqual(previous);
    expect(applyCreateRights([{ key: "sites.create", effect: "GRANT" }], set(), none, [])).toEqual([{ key: "sites.create", effect: "GRANT" }]);
  });

  it("reports the state per right", () => {
    expect(createRightState("sites.create", true, [], false)).toBe("role");
    expect(createRightState("sites.create", false, [{ key: "sites.create", effect: "GRANT" }])).toBe("grant");
    expect(createRightState("sites.create", true, [{ key: "sites.create", effect: "DENY" }])).toBe("off");
    expect(createRightState("sites.create", false, [], true)).toBe("role");
  });

  it("lists only newly switched-on rights for the escalation check", () => {
    expect(newlyGrantedCreateRights(set("sites.create", "companies.create"), new Set(["companies.create"]), [{ key: "sites.create", effect: "GRANT" }])).toEqual([]);
    expect(newlyGrantedCreateRights(set("sites.read", "sites.create"), none, [])).toEqual(["sites.read", "sites.create"]);
  });

  it("is scoped only when the right comes from the toggle alone", () => {
    expect(createIsScoped(false, false)).toBe(true);
    expect(createIsScoped(true, false)).toBe(false);
    expect(createIsScoped(false, true)).toBe(false);
  });

  it("stores users.read when Can create/manage employees is on, and drops a create-site GRANT when access is off", () => {
    const rows = applyCreateRights([], set("users.create"), none);
    expect(rows.sort((a, b) => a.key.localeCompare(b.key))).toEqual([{ key: "users.create", effect: "GRANT" }, { key: "users.read", effect: "GRANT" }]);
    expect(applyCreateRights([{ key: "sites.create", effect: "GRANT" }, { key: "sites.read", effect: "GRANT" }], set(), none)).toEqual([]);
  });
});
