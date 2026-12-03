"use client";

import { useMemo, useState } from "react";

import { ACCESS_REQUIRED_BY, ACCESS_RIGHTS, CREATE_RIGHTS, MANAGE_RIGHTS, type UserRightKey } from "@/lib/auth/create-rights";

/**
 * Access / create / manage checkboxes for the Add user, Edit user and user detail forms.
 *  - `roleHeld`: rights the selected ROLE already includes (ticked + locked "included in the role");
 *  - `editorHolds`: rights the person using the form holds; others are locked (you cannot grant what you do not have);
 *  - `initial`: rights currently granted personally to the user.
 * Create / manage of sites or groups stays locked until the matching access toggle is on.
 * The hidden `createRightsPresent` marker tells the server the toggles are part of this form.
 */
export function CreateRightsToggles({ roleHeld, editorHolds, initial = [], compact = false }: { roleHeld: readonly string[]; editorHolds: readonly string[]; initial?: readonly string[]; compact?: boolean }) {
  const [on, setOn] = useState<Set<string>>(() => new Set(initial));
  const effective = (key: string) => roleHeld.includes(key) || on.has(key);
  const toggle = (key: string, checked: boolean) => setOn((current) => {
    const next = new Set(current);
    if (checked) next.add(key);
    else {
      next.delete(key);
      for (const [dependent, need] of Object.entries(ACCESS_REQUIRED_BY)) if (need === key) next.delete(dependent);
    }
    return next;
  });
  const sections = useMemo(() => ([
    { title: "Access", rights: ACCESS_RIGHTS },
    { title: "Create", rights: CREATE_RIGHTS },
    { title: "Manage", rights: MANAGE_RIGHTS },
  ]), []);
  return (
    <fieldset className={`rounded-md border p-2 ${compact ? "" : "mt-3"}`} data-testid="create-rights">
      <legend className="px-1 text-xs font-semibold">Access, create and manage rights</legend>
      <input type="hidden" name="createRightsPresent" value="1" />
      <div className="grid gap-3">
        {sections.map((section) => (
          <div key={section.title}>
            <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[#647386]">{section.title}</p>
            <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {section.rights.map((right) => {
                const byRole = roleHeld.includes(right.key);
                const mayEdit = editorHolds.includes(right.key);
                const need = ACCESS_REQUIRED_BY[right.key as UserRightKey];
                const accessOff = Boolean(need && !effective(need));
                const checked = byRole || on.has(right.key);
                const locked = byRole || !mayEdit || accessOff;
                return (
                  <label key={right.key} className={`flex items-start gap-2 text-xs ${locked ? "opacity-70" : ""}`} title={right.hint}>
                    <input
                      type="checkbox"
                      name={locked ? undefined : "createRights"}
                      value={right.key}
                      checked={checked && !accessOff}
                      disabled={locked}
                      onChange={(event) => toggle(right.key, event.target.checked)}
                      className="mt-0.5"
                    />
                    {locked && !byRole && !accessOff && on.has(right.key) ? <input type="hidden" name="createRights" value={right.key} /> : null}
                    <span>
                      <span className="font-medium">{right.label}</span>
                      {byRole ? <span className="block text-[11px] text-[#647386]">Included in the role</span>
                        : accessOff ? <span className="block text-[11px] text-[#647386]">Turn on {need === "sites.read" ? "Can access sites" : "Can access upline groups"} first</span>
                        : !mayEdit ? <span className="block text-[11px] text-[#647386]">You do not hold this right</span>
                        : <span className="block text-[11px] text-[#647386]">{right.hint}</span>}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </fieldset>
  );
}

export type { UserRightKey };
