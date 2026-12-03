/** Pure helpers for "you can only hand out access you hold yourself" (kept free of server imports so they can be unit tested). */

/** Toggles switched on in `requested` that are NOT already on in `existing` and are not held by the actor. Toggles the target already has are left alone. */
export function toggleKeysBeyond<K extends string>(keys: readonly K[], requested: Record<K, boolean>, existing: Record<K, boolean> | null | undefined, held: Record<K, boolean>): K[] {
  return keys.filter((key) => requested[key] && !(existing && existing[key]) && !held[key]);
}

/** A FULL level row also carries company-level rights (agents, IDs, company edit), so only an actor with FULL on that company may hand it out. */
export function levelBeyond(requested: "READ" | "FULL", actorLevel: "READ" | "FULL", existing: "READ" | "FULL" | null | undefined) {
  return requested === "FULL" && actorLevel !== "FULL" && existing !== "FULL";
}

/**
 * Nested `userAccess` create for a new company: a creator who is not a SuperAdmin gets a FULL grant on it in the same transaction
 * (SuperAdmin sees every company anyway), so the company they just made is always openable by them. Clamped by the role at check time.
 */
export function creatorCompanyAccess(userId: string, creatorIsSuperAdmin: boolean) {
  return creatorIsSuperAdmin ? undefined : { create: { userId, level: "FULL" as const } };
}
