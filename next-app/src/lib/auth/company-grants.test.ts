import { describe, expect, it } from "vitest";

import {
  CAPABILITY_KEYS, ceilingFromPermissions, fullCeiling, fullGrants, grantsForPreset, grantsOfRow, hasAnyGrant, levelFor, normalizeGrants,
  parseCompanyGrantsPayload, presetOf, readOnlyGrants, type GrantSet,
} from "./company-grants";

const EMPLOYEE = ceilingFromPermissions(["ledger.read", "ledger.create", "ledger.update", "settlements.read", "settlements.create", "reports.read", "reports.export"]);
const MANAGER = ceilingFromPermissions(["ledger.read", "ledger.create", "ledger.update", "settlements.read", "settlements.create", "reports.read", "reports.generate", "reports.deliver"]);
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const on = (...keys: (typeof CAPABILITY_KEYS)[number][]) => Object.fromEntries(keys.map((key) => [key, true]));

describe("role ceilings", () => {
  it("Employee can never delete, reverse or generate/send reports", () => {
    expect(EMPLOYEE).toMatchObject({ entries_view: true, entries_create: true, entries_edit: true, entries_delete: false, settlements_view: true, settlements_create: true, settlements_edit: true, settlements_delete: false, reports_view: true, reports_create: false });
  });
  it("Manager never deletes but can send reports", () => {
    expect(MANAGER).toMatchObject({ entries_delete: false, settlements_delete: false, reports_create: true, entries_edit: true });
  });
});

describe("presets", () => {
  it("Read Only = every view on, every action off; Full = the whole ceiling", () => {
    const ro = readOnlyGrants(EMPLOYEE);
    expect(CAPABILITY_KEYS.filter((key) => ro[key])).toEqual(["entries_view", "settlements_view", "reports_view"]);
    expect(fullGrants(EMPLOYEE)).toEqual(EMPLOYEE);
    expect(grantsForPreset("NONE", EMPLOYEE)).toEqual(Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, false])));
  });
  it("names the preset, or Custom when toggles differ from every preset", () => {
    expect(presetOf(grantsForPreset("NONE"))).toBe("NONE");
    expect(presetOf(readOnlyGrants(EMPLOYEE), EMPLOYEE)).toBe("READ_ONLY");
    expect(presetOf(fullGrants(EMPLOYEE), EMPLOYEE)).toBe("FULL");
    expect(presetOf(normalizeGrants(on("entries_view", "entries_create"), EMPLOYEE), EMPLOYEE)).toBe("CUSTOM");
  });
  it("only the Full Access preset gets the coarse FULL level", () => {
    expect(levelFor(fullGrants(EMPLOYEE), EMPLOYEE)).toBe("FULL");
    expect(levelFor(readOnlyGrants(EMPLOYEE), EMPLOYEE)).toBe("READ");
    expect(levelFor(normalizeGrants(on("entries_view", "entries_create"), EMPLOYEE), EMPLOYEE)).toBe("READ");
  });
});

describe("normalizeGrants", () => {
  it("clamps to the role ceiling", () => {
    const grants = normalizeGrants(on(...CAPABILITY_KEYS), EMPLOYEE);
    expect(grants).toEqual(EMPLOYEE);
    expect(grants.entries_delete).toBe(false);
  });
  it("an action toggle requires its view toggle", () => {
    const grants = normalizeGrants(on("entries_create", "settlements_view"), fullCeiling());
    expect(grants.entries_create).toBe(false);
    expect(grants.settlements_view).toBe(true);
  });
  it("ignores unknown keys and junk input", () => {
    expect(hasAnyGrant(normalizeGrants({ nope: true, entries_view: "yes" }))).toBe(false);
    expect(hasAnyGrant(normalizeGrants(null))).toBe(false);
    expect(hasAnyGrant(normalizeGrants("entries_view"))).toBe(false);
  });
  it("a custom grant keeps exactly what was ticked (entries view + create, no settlements)", () => {
    const grants = normalizeGrants(on("entries_view", "entries_create"), MANAGER);
    expect(CAPABILITY_KEYS.filter((key) => grants[key])).toEqual(["entries_view", "entries_create"]);
  });
});

describe("grantsOfRow (rows saved before granular toggles existed)", () => {
  it("NULL permissions derive from the level", () => {
    expect(grantsOfRow({ level: "READ", permissions: null })).toEqual(readOnlyGrants());
    expect(grantsOfRow({ level: "FULL", permissions: null })).toEqual(fullGrants());
  });
  it("stored toggles on a READ (custom) row are re-normalized", () => {
    const row = grantsOfRow({ level: "READ", permissions: { entries_create: true } });
    expect(hasAnyGrant(row)).toBe(false); // create without view is dropped
  });
  it("FULL always means the Full Access preset: toggles added later (entry delete, Send WhatsApp) are on, the role still clamps", () => {
    const row = grantsOfRow({ level: "FULL", permissions: { entries_view: true, entries_delete: false } });
    expect(row).toEqual(fullGrants());
    expect(normalizeGrants(row, EMPLOYEE).reports_send).toBe(false);
  });
  it("a custom row saved before Send WhatsApp existed keeps sending if it had Generate / send", () => {
    expect(grantsOfRow({ level: "READ", permissions: { reports_view: true, reports_create: true } }).reports_send).toBe(true);
    expect(grantsOfRow({ level: "READ", permissions: { reports_view: true, reports_create: true, reports_send: false } }).reports_send).toBe(false);
    expect(grantsOfRow({ level: "READ", permissions: { reports_view: true } }).reports_send).toBe(false);
  });
  it("Send WhatsApp needs the role's reports.whatsapp switch and the Reports view toggle", () => {
    expect(ceilingFromPermissions(["reports.read"]).reports_send).toBe(false);
    expect(ceilingFromPermissions(["reports.read", "reports.whatsapp"]).reports_send).toBe(true);
    expect(normalizeGrants({ reports_send: true }).reports_send).toBe(false);
  });
});

describe("parseCompanyGrantsPayload", () => {
  it("drops companies with nothing on, bad ids, and clamps to the ceiling", () => {
    const payload = JSON.stringify({ [A]: on(...CAPABILITY_KEYS), [B]: {}, "not-a-uuid": on("entries_view") });
    const rows = parseCompanyGrantsPayload(payload, EMPLOYEE);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ companyId: A, level: "FULL" });
    expect((rows[0]!.grants as GrantSet).entries_delete).toBe(false);
  });
  it("returns nothing for malformed JSON", () => {
    expect(parseCompanyGrantsPayload("{oops", EMPLOYEE)).toEqual([]);
    expect(parseCompanyGrantsPayload("[]", EMPLOYEE)).toEqual([]);
  });
});

describe("preset of a stored FULL row under a smaller role ceiling", () => {
  it("reads back as Full access, not Custom (regression: Employee Full access showed Custom after reload)", () => {
    expect(presetOf(grantsOfRow({ level: "FULL", permissions: null }), EMPLOYEE)).toBe("FULL");
    expect(presetOf(grantsOfRow({ level: "READ", permissions: null }), EMPLOYEE)).toBe("READ_ONLY");
  });
});

describe("record toggles (expenses, agents, IDs, company edit)", () => {
  const MANAGER_RECORDS = ceilingFromPermissions(["ledger.read", "agents.create", "agents.update", "identifiers.create", "identifiers.update", "companies.update", "expenses.create", "expenses.update", "expenses.delete"]);
  const EMPLOYEE_RECORDS = ceilingFromPermissions(["ledger.read", "expenses.delete"]);
  it("are capped by the role: Employee keeps only expense delete, never agent / ID / company rights", () => {
    expect(EMPLOYEE_RECORDS).toMatchObject({ expenses_delete: true, expenses_create: false, expenses_edit: false, agents_create: false, identifiers_create: false, company_edit: false });
    expect(MANAGER_RECORDS).toMatchObject({ expenses_create: true, agents_create: true, agents_edit: true, identifiers_create: true, identifiers_edit: true, company_edit: true });
  });
  it("need the Entries view toggle", () => {
    const withoutView = normalizeGrants(on("agents_create", "expenses_edit", "company_edit"), MANAGER_RECORDS);
    expect(hasAnyGrant(withoutView)).toBe(false);
    const withView = normalizeGrants(on("entries_view", "agents_create", "expenses_edit", "company_edit"), MANAGER_RECORDS);
    expect(withView).toMatchObject({ agents_create: true, expenses_edit: true, company_edit: true, agents_edit: false });
  });
  it("Read only never carries them, Full carries everything the role allows", () => {
    expect(readOnlyGrants(MANAGER_RECORDS).agents_create).toBe(false);
    expect(presetOf(grantsOfRow({ level: "FULL", permissions: null }), MANAGER_RECORDS)).toBe("FULL");
    expect(presetOf(grantsOfRow({ level: "FULL", permissions: null }), EMPLOYEE_RECORDS)).toBe("FULL");
    expect(grantsForPreset("FULL", EMPLOYEE_RECORDS).agents_create).toBe(false);
  });
  it("a Custom set that equals everything the role allows reads back as Full access", () => {
    const all = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, true]));
    expect(presetOf(normalizeGrants(all, MANAGER_RECORDS), MANAGER_RECORDS)).toBe("FULL");
  });
  it("old Custom rows keep their meaning: Entries delete used to cover expense deletes", () => {
    const row = grantsOfRow({ level: "READ", permissions: { entries_view: true, entries_delete: true } });
    expect(row.expenses_delete).toBe(true);
    expect(grantsOfRow({ level: "READ", permissions: { entries_view: true, entries_delete: true, expenses_delete: false } }).expenses_delete).toBe(false);
    expect(grantsOfRow({ level: "READ", permissions: { entries_view: true } }).expenses_delete).toBe(false);
  });
});
