/** Pure role rules for user administration (kept free of server imports so they can be unit tested). */

export const SUPER_ADMIN_ROLE = "superadmin";

type RoleHolder = { roles: { role: { key: string } }[] };

export function isSuperAdmin(user: RoleHolder | null | undefined) {
  return Boolean(user?.roles.some(({ role }) => role.key === SUPER_ADMIN_ROLE));
}

export const ADMIN_ROLE = "admin";

export function isAdmin(user: RoleHolder | null | undefined) {
  return Boolean(user?.roles.some(({ role }) => role.key === ADMIN_ROLE));
}

/**
 * Only a SuperAdmin may create or promote anyone to SuperAdmin or Admin. A non-SuperAdmin keeps the role an account already has
 * (`currentRoleKey`), so an Admin editing their own account is not forced out of the Admin role.
 */
export const MANAGER_ROLE = "manager";
export const EMPLOYEE_ROLE = "employee";

export function isManager(user: RoleHolder | null | undefined) {
  return Boolean(user?.roles.some(({ role }) => role.key === MANAGER_ROLE));
}

export function isEmployeeOnly(user: RoleHolder | null | undefined) {
  const keys = user?.roles.map(({ role }) => role.key) ?? [];
  return keys.includes(EMPLOYEE_ROLE) && !keys.some((key) => key === SUPER_ADMIN_ROLE || key === ADMIN_ROLE || key === MANAGER_ROLE);
}

/**
 * Only a SuperAdmin may create or promote anyone to SuperAdmin or Admin. A non-SuperAdmin keeps the role an account already has
 * (`currentRoleKey`), so an Admin editing their own account is not forced out of the Admin role.
 * An Employee (actorIsEmployee) may only assign the Employee role.
 */
export function canAssignRole(actorIsSuperAdmin: boolean, roleKey: string | null | undefined, currentRoleKey?: string | null, actorIsEmployee = false) {
  if (actorIsEmployee) return roleKey === EMPLOYEE_ROLE;
  if (actorIsSuperAdmin) return true;
  if (roleKey === SUPER_ADMIN_ROLE) return false;
  if (roleKey === ADMIN_ROLE) return currentRoleKey === ADMIN_ROLE;
  return true;
}

/**
 * Only a SuperAdmin may edit, suspend, activate, reset the password of or sign out a SuperAdmin or an Admin account.
 * An Admin may still manage their own account (`isSelf`).
 */
export function canManageUser(actorIsSuperAdmin: boolean, targetIsSuperAdmin: boolean, targetIsAdmin = false, isSelf = false, actorIsEmployee = false, targetIsManager = false) {
  if (actorIsEmployee) return !targetIsSuperAdmin && !targetIsAdmin && !targetIsManager;
  if (actorIsSuperAdmin) return true;
  if (targetIsSuperAdmin) return false;
  return !targetIsAdmin || isSelf;
}
