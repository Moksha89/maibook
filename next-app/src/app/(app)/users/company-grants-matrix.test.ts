import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { ceilingFromPermissions, readOnlyGrants } from "@/lib/auth/company-grants";
import { CompanyGrantsMatrix } from "./company-grants-matrix";

const employee = { id: "r1", name: "Employee", key: "employee", ceiling: ceilingFromPermissions(["ledger.read", "ledger.create", "ledger.update", "settlements.read", "settlements.create", "reports.read"]) };
const companies = [{ id: "11111111-1111-4111-8111-111111111111", name: "E2E-A" }, { id: "22222222-2222-4222-8222-222222222222", name: "E2E-B" }];

describe("CompanyGrantsMatrix (server-rendered markup)", () => {
  it("lists every company with its preset and posts only companies that have something on", () => {
    const html = renderToStaticMarkup(createElement(CompanyGrantsMatrix, { companies, role: employee, initial: { [companies[0]!.id]: readOnlyGrants(employee.ceiling) } }));
    expect(html).toContain("E2E-A");
    expect(html).toContain("E2E-B");
    expect(html).toContain("1 of 2 companies");
    const payload = /name="companyGrants" value="([^"]*)"/.exec(html)?.[1]?.replaceAll("&quot;", '"') ?? "";
    expect(Object.keys(JSON.parse(payload))).toEqual([companies[0]!.id]);
    expect(JSON.parse(payload)[companies[0]!.id]).toMatchObject({ entries_view: true, entries_create: false });
  });
  it("shows Custom when the stored toggles match no preset", () => {
    const grants = { ...readOnlyGrants(employee.ceiling), entries_create: true };
    const html = renderToStaticMarkup(createElement(CompanyGrantsMatrix, { companies, role: employee, initial: { [companies[1]!.id]: grants } }));
    expect(html).toContain("<option value=\"CUSTOM\" selected=\"\">Custom</option>");
  });
  it("tells a SuperAdmin no per-company access is needed", () => {
    const html = renderToStaticMarkup(createElement(CompanyGrantsMatrix, { companies, role: { ...employee, key: "superadmin" } }));
    expect(html).toContain("every company");
    expect(html).not.toContain("companyGrants");
  });
});
