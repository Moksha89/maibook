import { describe, expect, it } from "vitest";

import {
  CAPABILITY_KEYS, CAPABILITY_PERMISSION, ceilingFromPermissions, fullGrants, grantsOfRow, hasAnyGrant, levelFor, normalizeGrants,
  parsePartnerGrantsPayload, partnerAccessHiddenFor, partnerGrantsApply, partnerGrantsManageable, partnerTabVisible, presetOf, readOnlyGrants,
} from "./partner-grants";

// An Employee-like ceiling without reports.whatsapp (the real seeded Employee now also holds it: WhatsApp reports are always on).
const EMPLOYEE = ceilingFromPermissions(["owners.read", "owners.update", "ledger.delete", "reports.read", "reports.export"]);
const MANAGER = ceilingFromPermissions(["owners.read", "owners.create", "owners.update", "ledger.delete", "reports.read", "reports.generate", "reports.whatsapp"]);
const P1 = "11111111-1111-4111-8111-111111111111";

describe("partner grants (owners / business partners)", () => {
  it("has profile / entries / reports toggles and never maps entry delete to deleting the partner", () => {
    expect([...CAPABILITY_KEYS]).toEqual(["profile_view", "profile_edit", "entries_view", "entries_create", "entries_edit", "entries_delete", "reports_view", "reports_send"]);
    expect(CAPABILITY_PERMISSION.entries_delete).toBe("ledger.delete");
    expect(Object.values(CAPABILITY_PERMISSION)).not.toContain("owners.delete");
    expect(CAPABILITY_PERMISSION.reports_send).toBe("reports.whatsapp");
  });
  it("ceiling without reports.whatsapp: entry delete yes, WhatsApp send no", () => {
    expect(EMPLOYEE).toMatchObject({ entries_delete: true, entries_create: true, profile_edit: true, reports_send: false });
    expect(MANAGER.reports_send).toBe(true);
  });
  it("Read only / Full presets and None = no row", () => {
    expect(CAPABILITY_KEYS.filter((key) => readOnlyGrants(EMPLOYEE)[key])).toEqual(["profile_view", "entries_view", "reports_view"]);
    expect(presetOf(fullGrants(EMPLOYEE), EMPLOYEE)).toBe("FULL");
    expect(levelFor(fullGrants(EMPLOYEE), EMPLOYEE)).toBe("FULL");
    expect(presetOf({ ...readOnlyGrants(EMPLOYEE), entries_create: true }, EMPLOYEE)).toBe("CUSTOM");
    expect(parsePartnerGrantsPayload(JSON.stringify({ [P1]: {} }), EMPLOYEE)).toEqual([]);
  });
  it("an action needs its view, and the role ceiling clamps tampered payloads", () => {
    expect(hasAnyGrant(normalizeGrants({ entries_delete: true }))).toBe(false);
    const [row] = parsePartnerGrantsPayload({ [P1]: Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, true])) }, EMPLOYEE);
    expect(row!.grants.reports_send).toBe(false);
    expect(row!.level).toBe("FULL");
  });
  it("stored rows: FULL = everything the role allows, NULL READ = read only", () => {
    expect(grantsOfRow({ level: "FULL", permissions: null })).toEqual(fullGrants());
    expect(grantsOfRow({ level: "READ", permissions: null })).toEqual(readOnlyGrants());
  });
  it("per-partner grants apply to Admin users only; Employee / Manager / custom roles never use them", () => {
    expect(partnerGrantsApply(["admin"])).toBe(true);
    for (const key of ["employee", "manager", "superadmin", "custom_role"]) expect(partnerGrantsApply([key])).toBe(false);
    expect(partnerAccessHiddenFor(["employee"])).toBe(true);
    expect(partnerAccessHiddenFor(["manager"])).toBe(true);
    expect(partnerAccessHiddenFor(["custom_role"])).toBe(true);
    expect(partnerAccessHiddenFor(["admin"])).toBe(false);
    expect(partnerAccessHiddenFor(["superadmin"])).toBe(false);
  });
  it("tab + editor gate: both editor AND target must be Admin or SuperAdmin; only an Admin target is editable", () => {
    // Manager / Employee / custom editors see nothing, whoever the target is.
    for (const editor of ["manager", "employee", "custom_role"]) for (const target of ["admin", "superadmin", "employee", "manager"]) {
      expect(partnerTabVisible([editor], [target])).toBe(false);
      expect(partnerGrantsManageable([editor], [target])).toBe(false);
    }
    // Admin editor: sees the tab for an Admin target, not for an Employee / Manager / custom target.
    expect(partnerTabVisible(["admin"], ["admin"])).toBe(true);
    expect(partnerGrantsManageable(["admin"], ["admin"])).toBe(true);
    for (const target of ["employee", "manager", "custom_role"]) {
      expect(partnerTabVisible(["admin"], [target])).toBe(false);
      expect(partnerGrantsManageable(["admin"], [target])).toBe(false);
    }
    // SuperAdmin editor: Admin target editable; SuperAdmin target needs none; others blocked.
    expect(partnerGrantsManageable(["superadmin"], ["admin"])).toBe(true);
    expect(partnerGrantsManageable(["superadmin"], ["superadmin"])).toBe(false);
    expect(partnerTabVisible(["superadmin"], ["superadmin"])).toBe(true);
    for (const target of ["employee", "manager", "custom_role"]) expect(partnerGrantsManageable(["superadmin"], [target])).toBe(false);
  });
});
