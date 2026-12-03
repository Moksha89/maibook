"use client";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useModalAction } from "@/components/ui/use-modal-action";
import type { ActionState } from "@/lib/actions/types";
import { capabilityViewKey, hasAnyGrant, normalizeGrants, type CapabilityKey, type GrantSet } from "@/lib/auth/company-grants";
import { CompanyGrantsMatrix, type RoleOption } from "../company-grants-matrix";
import { PartnerGrantsMatrix } from "../partner-grants-matrix";
import type { GrantSet as PartnerGrantSet } from "@/lib/auth/partner-grants";
import { CreateRightsToggles } from "../create-rights-toggles";
import { AssignmentMatrix, type AssignableItem } from "../assignment-matrix";
import { updateUserCompanyGrantsAction, updateUserAssignmentsAction, updateUserCreateRightsAction, updateUserLimitsAction, updateUserPartnerGrantsAction } from "./actions";

function Message({ state }: { state: ActionState }) {
  return state.message ? <p className={`mt-2 text-xs ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null;
}

/** Company access tab: the same per-company matrix as the Edit form (None / Read only / Full / Custom + every toggle), saved in place. */
export function CompanyAccessEditor({ userId, companies, role, initial }: { userId: string; companies: { id: string; name: string }[]; role: RoleOption; initial: Record<string, GrantSet> }) {
  const [state, action, pending] = useModalAction(updateUserCompanyGrantsAction, {} as ActionState);
  return (
    <form action={action} className="mb-3 rounded-lg border bg-white p-3">
      <input type="hidden" name="userId" value={userId} />
      <h2 className="text-sm font-bold">Change company access</h2>
      <CompanyGrantsMatrix companies={companies} role={role} initial={initial} />
      <Message state={state} />
      <div className="mt-2 flex justify-end"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save company access"}</Button></div>
    </form>
  );
}

/** Partner access tab (Admin target, Admin / SuperAdmin editor only): the per-partner grant matrix, saved in place. Company-derived access is unaffected. */
export function PartnerAccessEditor({ userId, partners, role, editorRoleKeys, initial }: { userId: string; partners: { id: string; name: string }[]; role: RoleOption; editorRoleKeys: string[]; initial: Record<string, PartnerGrantSet> }) {
  const [state, action, pending] = useModalAction(updateUserPartnerGrantsAction, {} as ActionState);
  return (
    <form action={action} className="mb-3 rounded-lg border bg-white p-3">
      <input type="hidden" name="userId" value={userId} />
      <h2 className="text-sm font-bold">Change direct partner grants</h2>
      <PartnerGrantsMatrix partners={partners} role={role} editorRoleKeys={editorRoleKeys} initial={initial} />
      <Message state={state} />
      <div className="mt-2 flex justify-end"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save partner grants"}</Button></div>
    </form>
  );
}

/**
 * One tab's toggles (e.g. agent create / edit) for every company, saved in place. The other toggles of each company are kept as they are.
 * Turning an action on also turns on its view (and any extra prerequisites); turning a view off clears its actions; the role ceiling disables
 * what the role can never do. The server re-applies every rule.
 */
export function GrantKeysEditor({ userId, title, companies, ceiling, actorHeld, initial, keys, labels, requires = {} }: { userId: string; title: string; companies: { id: string; name: string }[]; ceiling: GrantSet; /** Non-SuperAdmin actor: what they hold per company (they can't hand out more). */ actorHeld?: Record<string, GrantSet>; initial: Record<string, GrantSet>; keys: CapabilityKey[]; labels: string[]; requires?: Partial<Record<CapabilityKey, CapabilityKey[]>> }) {
  const [state, action, pending] = useModalAction(updateUserCompanyGrantsAction, {} as ActionState);
  const empty = () => normalizeGrants({}, ceiling);
  const [grants, setGrants] = useState<Record<string, GrantSet>>(() => Object.fromEntries(companies.map((company) => [company.id, initial[company.id] ? normalizeGrants(initial[company.id], ceiling) : empty()])));
  const toggle = (companyId: string, key: CapabilityKey, value: boolean) => setGrants((current) => {
    const next: GrantSet = { ...current[companyId]! , [key]: value };
    const view = capabilityViewKey(key);
    if (value) { if (key !== view) next[view] = true; for (const extra of requires[key] ?? []) { next[extra] = true; next[capabilityViewKey(extra)] = true; } }
    if (!value && key === view) for (const other of Object.keys(next) as CapabilityKey[]) if (capabilityViewKey(other) === view) next[other] = false;
    return { ...current, [companyId]: normalizeGrants(next, ceiling) };
  });
  const payload = JSON.stringify(Object.fromEntries(Object.entries(grants).filter(([, set]) => hasAnyGrant(set))));
  return (
    <form action={action} className="mb-3 overflow-hidden rounded-lg border bg-white">
      <input type="hidden" name="userId" value={userId} />
      <input type="hidden" name="companyGrants" value={payload} />
      <div className="border-b px-3 py-2"><h2 className="text-sm font-bold">{title}</h2><p className="mt-0.5 text-[11px] text-[#647386]">Ticking an action also gives the view it needs (a company with nothing ticked gets access). Greyed out = the user&apos;s role can never do it.</p></div>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-3 py-2">Company</th>{labels.map((label) => <th key={label} className="whitespace-nowrap px-3 py-2 text-center">{label}</th>)}</tr></thead>
          <tbody>{companies.map((company) => (
            <tr key={company.id} className="border-t hover:bg-[#fafbfc]">
              <td className="whitespace-nowrap px-3 py-2 font-semibold">{company.name}</td>
              {keys.map((key, index) => <td key={key} className="px-3 py-2 text-center"><input type="checkbox" aria-label={`${company.name}: ${labels[index]}`} className="size-4 accent-[#a97819]" checked={Boolean(grants[company.id]?.[key])} disabled={pending || !ceiling[key] || (actorHeld ? !actorHeld[company.id]?.[key] && !initial[company.id]?.[key] : false)} onChange={(event) => toggle(company.id, key, event.target.checked)} /></td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
      {!companies.length ? <p className="px-3 py-6 text-center text-xs text-[#647386]">No companies you can give access to.</p> : null}
      <div className="px-3 pb-3"><Message state={state} /><div className="mt-2 flex justify-end"><Button type="submit" size="sm" disabled={pending || !companies.length}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save"}</Button></div></div>
    </form>
  );
}

/** Devices & security tab: device limit (1–10) and account expiry, saved in place. */
export function LimitsEditor({ userId, maxDevices, expiresAt }: { userId: string; maxDevices: number; expiresAt: string }) {
  const [state, action, pending] = useModalAction(updateUserLimitsAction, {} as ActionState);
  const fe = (name: string) => (state.status === "error" ? state.fieldErrors?.[name]?.[0] : undefined);
  return (
    <form action={action} className="mb-3 rounded-lg border bg-white p-3">
      <input type="hidden" name="userId" value={userId} />
      <h2 className="text-sm font-bold">Change device limit and expiry</h2>
      <div className="mt-2 grid gap-2 sm:grid-cols-3">
        <label className="text-xs font-bold text-[#0d1a2c]">Device limit (1–10)<Input name="maxDevices" type="number" min="1" max="10" required className="mt-1" defaultValue={maxDevices} error={fe("maxDevices")} /></label>
        <label className="text-xs font-bold text-[#0d1a2c]">Account expiry (empty = never)<Input name="expiresAt" type="date" className="mt-1" defaultValue={expiresAt} error={fe("expiresAt")} /></label>
        <div className="flex items-end"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save"}</Button></div>
      </div>
      <Message state={state} />
    </form>
  );
}

/** Other access tab: "Can create companies / sites / upline groups" for this user, saved in place (updateUserCreateRightsAction). */
export function CreateRightsEditor({ userId, roleHeld, editorHolds, initial }: { userId: string; roleHeld: string[]; editorHolds: string[]; initial: string[] }) {
  const [state, action, pending] = useModalAction(updateUserCreateRightsAction, {} as ActionState);
  return (
    <form action={action} className="mb-3 rounded-lg border bg-white p-3">
      <input type="hidden" name="userId" value={userId} />
      <h2 className="text-sm font-bold">Change create rights</h2>
      <CreateRightsToggles roleHeld={roleHeld} editorHolds={editorHolds} initial={initial} compact />
      <Message state={state} />
      <div className="mt-2 flex justify-end"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save create rights"}</Button></div>
    </form>
  );
}

/** Other access tab: site / upline-group assignments for an Employee, saved in place. */
export function AssignmentsEditor({ userId, sites, groups, initialSites, initialGroups }: { userId: string; sites: AssignableItem[]; groups: AssignableItem[]; initialSites: Record<string, "READ" | "FULL">; initialGroups: Record<string, "READ" | "FULL"> }) {
  const [state, action, pending] = useModalAction(updateUserAssignmentsAction, {} as ActionState);
  return (
    <form action={action} className="mb-3 rounded-lg border bg-white p-3">
      <input type="hidden" name="userId" value={userId} />
      <h2 className="text-sm font-bold">Change site and upline group assignments</h2>
      <AssignmentMatrix sites={sites} groups={groups} initialSites={initialSites} initialGroups={initialGroups} />
      <Message state={state} />
      <div className="mt-2 flex justify-end"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save assignments"}</Button></div>
    </form>
  );
}
