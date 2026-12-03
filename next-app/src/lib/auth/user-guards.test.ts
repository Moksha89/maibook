import { describe, expect, it } from "vitest";

import { canAssignRole, canManageUser, isAdmin, isSuperAdmin } from "./user-guards";

const user = (...keys: string[]) => ({ roles: keys.map((key) => ({ role: { key } })) });

describe("user administration guards", () => {
  it("detects SuperAdmins", () => {
    expect(isSuperAdmin(user("superadmin"))).toBe(true);
    expect(isSuperAdmin(user("admin"))).toBe(false);
    expect(isSuperAdmin(null)).toBe(false);
  });
  it("detects Admins", () => {
    expect(isAdmin(user("admin"))).toBe(true);
    expect(isAdmin(user("manager"))).toBe(false);
    expect(isAdmin(null)).toBe(false);
  });
  it("only lets a SuperAdmin create or promote to SuperAdmin or Admin", () => {
    expect(canAssignRole(false, "superadmin")).toBe(false);
    expect(canAssignRole(true, "superadmin")).toBe(true);
    expect(canAssignRole(false, "admin")).toBe(false);
    expect(canAssignRole(false, "admin", "manager")).toBe(false);
    expect(canAssignRole(true, "admin")).toBe(true);
    expect(canAssignRole(false, "manager")).toBe(true);
    expect(canAssignRole(false, "employee", "admin")).toBe(true);
  });
  it("lets an Admin keep their own Admin role", () => {
    expect(canAssignRole(false, "admin", "admin")).toBe(true);
    expect(canAssignRole(false, "superadmin", "superadmin")).toBe(false);
  });
  it("stops admins acting on SuperAdmin and other Admin accounts", () => {
    expect(canManageUser(false, true)).toBe(false);
    expect(canManageUser(true, true)).toBe(true);
    expect(canManageUser(false, false)).toBe(true);
    expect(canManageUser(false, false, true)).toBe(false);
    expect(canManageUser(false, false, true, true)).toBe(true);
    expect(canManageUser(false, true, true, true)).toBe(false);
    expect(canManageUser(true, false, true)).toBe(true);
  });

  it("an Employee actor may only assign the Employee role and may only manage other Employees", () => {
    expect(canAssignRole(false, "employee", undefined, true)).toBe(true);
    expect(canAssignRole(false, "manager", undefined, true)).toBe(false);
    expect(canAssignRole(false, "admin", "admin", true)).toBe(false);
    expect(canManageUser(false, false, false, false, true, false)).toBe(true);
    expect(canManageUser(false, false, false, false, true, true)).toBe(false);
    expect(canManageUser(false, false, true, false, true, false)).toBe(false);
  });
});
