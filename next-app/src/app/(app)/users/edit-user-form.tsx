"use client";

import { useState } from "react";
import { useModalAction } from "@/components/ui/use-modal-action";

import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { FormFooter } from "@/components/ui/form-footer";
import type { ActionState } from "@/lib/actions/types";
import { updateUserAction } from "./actions";
import { Switch } from "@/components/ui/toggle";
import type { GrantSet } from "@/lib/auth/company-grants";
import { CompanyGrantsMatrix, type RoleOption } from "./company-grants-matrix";
import { PartnerGrantsMatrix } from "./partner-grants-matrix";
import { CreateRightsToggles } from "./create-rights-toggles";
import { AssignmentMatrix, type AssignableItem } from "./assignment-matrix";
import type { GrantSet as PartnerGrantSet } from "@/lib/auth/partner-grants";

export interface EditableUser {
  id: string; displayName: string; username: string; email: string | null; phone: string | null; roleId: string; maxDevices: number; expiresAt: string; otpEnabled: boolean;
  grants: Record<string, GrantSet>; partnerGrants?: Record<string, PartnerGrantSet>; overrides: Record<string, "GRANT" | "DENY">; createRights?: string[]; /** Create rights switched OFF for this user although the role has them (a stored DENY). */ createDenied?: string[]; siteAssignments?: Record<string, "READ" | "FULL">; groupAssignments?: Record<string, "READ" | "FULL">;
}

// Per-partner access is offered only to an Admin / SuperAdmin editing an ADMIN user (Employee / Manager / other roles never get it, even after a role change).
export function EditUserForm({ user, roles, companies, partners = [], editorRoleKeys, editorCreateHolds = [], modules, assignableSites = [], assignableGroups = [] }: { user: EditableUser; roles: RoleOption[]; companies: { id: string; name: string }[]; partners?: { id: string; name: string }[]; editorRoleKeys: string[]; editorCreateHolds?: string[]; modules: string[]; assignableSites?: AssignableItem[]; assignableGroups?: AssignableItem[] }) {
  const [state, action, pending] = useModalAction(updateUserAction, {} as ActionState);
  const [roleId, setRoleId] = useState(user.roleId);
  const fe = (name: string) => (state.status === "error" ? state.fieldErrors?.[name]?.[0] : undefined);
  return (
    <form autoComplete="off" action={action} className="rounded-lg border bg-white p-3">
      <input type="hidden" name="userId" value={user.id} />
      
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        <label className="text-xs font-bold text-[#0d1a2c]">Display name<Input name="displayName" error={fe("displayName")} className="mt-1" defaultValue={user.displayName} required /></label>
        <label className="text-xs font-bold text-[#0d1a2c]">Email<Input name="email" error={fe("email")} type="email" className="mt-1" defaultValue={user.email ?? ""} /></label>
        <label className="text-xs font-bold text-[#0d1a2c]">Phone<Input name="phone" error={fe("phone")} className="mt-1" defaultValue={user.phone ?? ""} /></label>
        <label className="text-xs font-bold text-[#0d1a2c]">Role<Select name="roleId" className="mt-1" defaultValue={user.roleId} required onChange={(event) => setRoleId(event.target.value)}>{roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</Select></label>
        <label className="text-xs font-bold text-[#0d1a2c]">Device limit<Input name="maxDevices" error={fe("maxDevices")} type="number" min="1" max="10" className="mt-1" defaultValue={user.maxDevices} required /></label>
        <label className="text-xs font-bold text-[#0d1a2c]">Account expiry<Input name="expiresAt" error={fe("expiresAt")} type="date" className="mt-1" defaultValue={user.expiresAt} /></label>
        <label className="text-xs font-bold text-[#0d1a2c] sm:col-span-2">Reset password (optional)<Input name="newPassword" type="password" className="mt-1" autoComplete="new-password" placeholder="New password (at least 8 characters)" minLength={8} error={fe("newPassword")} /></label>
        <Switch className="mt-5" name="otpEnabled" defaultChecked={user.otpEnabled} label="Require OTP at sign-in" />
      </div>
      <CompanyGrantsMatrix companies={companies} role={roles.find((role) => role.id === roleId)} initial={user.grants} />
      <PartnerGrantsMatrix partners={partners} role={roles.find((role) => role.id === roleId)} editorRoleKeys={editorRoleKeys} initial={user.partnerGrants} />
      <CreateRightsToggles roleHeld={(roles.find((role) => role.id === roleId)?.createHeld ?? []).filter((right) => !(user.createDenied ?? []).includes(right))} editorHolds={editorCreateHolds} initial={user.createRights ?? []} />
      {!["superadmin","admin","manager"].includes(roles.find((role) => role.id === roleId)?.key ?? "") ? <AssignmentMatrix sites={assignableSites} groups={assignableGroups} initialSites={user.siteAssignments} initialGroups={user.groupAssignments} /> : null}
      <details className="mt-3 rounded-md border p-2">
        <summary className="cursor-pointer text-xs font-semibold">Module overrides (optional)</summary>
        
        <div className="mt-2 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">{modules.map((module) => <label key={module} className="flex items-center justify-between gap-2 text-xs"><input type="hidden" name="overrideModules" value={module} /><span className="font-medium capitalize">{module.replace("_", " ")}</span><Select name={`override.${module}`} defaultValue={user.overrides[module] ?? ""}  compact><option value="">Role default</option><option value="GRANT">Grant</option><option value="DENY">Deny</option></Select></label>)}</div>
      </details>
      {state.message ? <p className={`mt-2 text-xs ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null}
      <FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save changes"}</Button></FormFooter>
    </form>
  );
}
