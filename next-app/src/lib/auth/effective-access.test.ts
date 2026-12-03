import { describe, expect, it } from "vitest";
import { ceilingFromPermissions as ceilingFromPartnerPermissions } from "./partner-grants";

import { ceilingFromPermissions } from "./company-grants";
import { canSendCompanyWhatsApp, effectiveCompanyAccess, effectivePartnerAccess, effectivePartnerAccessUnion, permissionChecker, roleCeilingOf } from "./effective-access";

const employee = ["ledger.read", "ledger.create", "ledger.delete", "expenses.delete", "reports.read", "reports.whatsapp", "owners.read", "owners.update", "settlements.read"];

describe("effective access of another user (same rules as the server)", () => {
  it("overrides win over the role; SuperAdmin holds everything", () => {
    const has = permissionChecker(false, employee, [{ key: "ledger.delete", effect: "DENY" }, { key: "agents.create", effect: "GRANT" }]);
    expect(has("ledger.delete")).toBe(false);
    expect(has("agents.create")).toBe(true);
    expect(has("ledger.read")).toBe(true);
    expect(permissionChecker(true, [])("settings.update")).toBe(true);
  });

  it("company: no row = None; the role caps a tampered row; Custom vs Read only vs Full; expenses list rule", () => {
    const has = permissionChecker(false, employee);
    const ceiling = roleCeilingOf(false, employee);
    expect(effectiveCompanyAccess(null, has, false, ceiling).level).toBe("None");
    const tampered = effectiveCompanyAccess({ level: "READ", permissions: { entries_view: true, agents_create: true, reports_create: true, expenses_delete: true } }, has, false, ceiling);
    expect(tampered.level).toBe("Custom");
    expect(tampered.effective).toMatchObject({ entries_view: true, agents_create: false, reports_create: false, expenses_delete: true });
    expect(tampered.expensesView).toBe(true); // role has expenses.delete + toggle on
    expect(effectiveCompanyAccess({ level: "READ", permissions: null }, has, false, ceiling).level).toBe("Read only");
    const full = effectiveCompanyAccess({ level: "FULL", permissions: null }, has, false, ceiling);
    expect(full.level).toBe("Full access");
    expect(full.effective.agents_create).toBe(false);
    expect(canSendCompanyWhatsApp(full, has)).toBe(true);
    expect(effectiveCompanyAccess({ level: "READ", permissions: null }, has, true, ceilingFromPermissions([])).level).toBe("All (SuperAdmin)");
  });

  it("partner: view / send need visibility, writes need FULL company access, each capped by the role", () => {
    const has = permissionChecker(false, ["owners.read", "reports.read", "reports.whatsapp"]);
    expect(effectivePartnerAccess(false, has, true, true)).toMatchObject({ profile_view: true, reports_send: true, profile_edit: false, entries_create: false });
    expect(effectivePartnerAccess(false, has, false, false).profile_view).toBe(false);
    expect(Object.values(effectivePartnerAccess(true, has, false, false)).every(Boolean)).toBe(true);
  });

  it("partner (Admin): union of company-derived access and the direct grant, with its source, capped by the role", () => {
    const has = permissionChecker(false, ["owners.read", "owners.update", "reports.read", "reports.whatsapp"]);
    const ceiling = ceilingFromPartnerPermissions(["owners.read", "owners.update", "reports.read", "reports.whatsapp"]);
    const none = { visible: false, write: false };
    // direct grant only (Read only row) -> view yes, write no
    const grantOnly = effectivePartnerAccessUnion(false, has, none, { level: "READ", permissions: null }, true, ceiling);
    expect(grantOnly).toMatchObject({ source: "grant", level: "Read only" });
    expect(grantOnly.effective).toMatchObject({ profile_view: true, profile_edit: false });
    // company-derived only (visible + write) -> view and writes
    const companyOnly = effectivePartnerAccessUnion(false, has, { visible: true, write: true }, null, true, ceiling);
    expect(companyOnly).toMatchObject({ source: "company" });
    expect(companyOnly.effective.profile_edit).toBe(true);
    // both: company view only + FULL grant -> union gives writes, source "both"
    const both = effectivePartnerAccessUnion(false, has, { visible: true, write: false }, { level: "FULL", permissions: null }, true, ceiling);
    expect(both.source).toBe("both");
    expect(both.effective).toMatchObject({ profile_edit: true, entries_create: true, entries_delete: false });
    // Employee / Manager style: the grant row is ignored when useGrant is false
    const ignored = effectivePartnerAccessUnion(false, has, none, { level: "FULL", permissions: null }, false, ceiling);
    expect(ignored.source).toBe("none");
    expect(Object.values(ignored.effective).some(Boolean)).toBe(false);
    // role cap: a FULL grant never gives what the role lacks
    const capped = effectivePartnerAccessUnion(false, permissionChecker(false, ["owners.read"]), none, { level: "FULL", permissions: null }, true, ceiling);
    expect(capped.effective).toMatchObject({ profile_view: true, profile_edit: false, reports_send: false });
    expect(effectivePartnerAccessUnion(true, has, none, null, false, ceiling).level).toBe("All (SuperAdmin)");
  });
});
