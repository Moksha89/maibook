import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";


import { ceilingFromPermissions as companyCeiling } from "@/lib/auth/company-grants";
import { ceilingFromPermissions, readOnlyGrants } from "@/lib/auth/partner-grants";
import { PartnerGrantsMatrix } from "./partner-grants-matrix";

const perms = ["owners.read", "owners.update", "ledger.delete", "reports.read"];
const employee = { id: "r1", name: "Employee", key: "employee", ceiling: companyCeiling(perms), partnerCeiling: ceilingFromPermissions(perms) };
const partners = [{ id: "11111111-1111-4111-8111-111111111111", name: "E2E-P1" }, { id: "22222222-2222-4222-8222-222222222222", name: "E2E-P2" }];

const admin = { ...employee, id: "r2", name: "Admin", key: "admin" };
const html = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(PartnerGrantsMatrix, { partners, editorRoleKeys: ["superadmin"], role: admin, ...props } as never));

describe("PartnerGrantsMatrix (server-rendered markup)", () => {
  it("Admin target + SuperAdmin editor: lists every partner with None / Read only / Full access / Custom and posts only partners with something on", () => {
    const out = html({ initial: { [partners[0]!.id]: readOnlyGrants(admin.partnerCeiling) } });
    for (const text of ["E2E-P1", "E2E-P2", "1 of 2 partners", ">None<", ">Read only<", ">Full access<", ">Custom<"]) expect(out).toContain(text);
    const payload = /name="partnerGrants" value="([^"]*)"/.exec(out)?.[1]?.replaceAll("&quot;", '"') ?? "";
    expect(Object.keys(JSON.parse(payload))).toEqual([partners[0]!.id]);
  });
  it("Admin target + Admin editor: shown too", () => {
    expect(html({ editorRoleKeys: ["admin"] })).toContain("partnerGrants");
  });
  it("renders nothing (and sends no partnerGrants) for Employee, Manager, custom and SuperAdmin targets, whoever the editor is", () => {
    for (const key of ["employee", "manager", "custom_role", "superadmin"]) for (const editor of [["superadmin"], ["admin"]]) {
      expect(html({ role: { ...employee, key }, editorRoleKeys: editor })).toBe("");
    }
  });
  it("renders nothing for a Manager / Employee / custom editor, even for an Admin target", () => {
    for (const editor of ["manager", "employee", "custom_role"]) expect(html({ editorRoleKeys: [editor] })).toBe("");
    expect(html({ role: undefined })).toBe("");
  });
  it("the Add user / Edit user forms and the detail Partner tab render the matrix with the editor's role keys", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of ["user-form.tsx", "edit-user-form.tsx", "[userId]/access-editors.tsx"]) {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
      expect(source).toMatch(/<PartnerGrantsMatrix[^\n]*editorRoleKeys=/);
      expect(source).not.toContain("RoleSwitches");
    }
  });
});
