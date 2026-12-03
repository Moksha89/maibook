"use client";

import { useState } from "react";
import { useModalAction } from "@/components/ui/use-modal-action";

import { LoaderCircle, UserPlus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { Input, Select } from "@/components/ui/input";
import { FormFooter } from "@/components/ui/form-footer";
import type { ActionState } from "@/lib/actions/types";
import { createUserAction } from "./actions";
import { CompanyGrantsMatrix, type RoleOption } from "./company-grants-matrix";
import { PartnerGrantsMatrix } from "./partner-grants-matrix";
import { CreateRightsToggles } from "./create-rights-toggles";
import { AssignmentMatrix, type AssignableItem } from "./assignment-matrix";

// Per-partner access is offered only when an Admin / SuperAdmin creates an ADMIN user (Employee / Manager / other roles never get it).
function UserFormBody({ roles, companies, partners = [], editorRoleKeys, editorCreateHolds = [], assignableSites = [], assignableGroups = [] }: { roles: RoleOption[]; companies: { id: string; name: string }[]; partners?: { id: string; name: string }[]; editorRoleKeys: string[]; editorCreateHolds?: string[]; assignableSites?: AssignableItem[]; assignableGroups?: AssignableItem[] }) {
  const [state, action, pending] = useModalAction(createUserAction, {} as ActionState);
  const [roleId, setRoleId] = useState("");
  const fe = (name: string) => (state.status === "error" ? state.fieldErrors?.[name]?.[0] : undefined);
  return <><form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><div className="mb-3 flex items-center gap-2"><UserPlus className="size-4 text-[#a97819]" /><h2 className="text-sm font-bold">Add user</h2></div><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"><Input name="displayName" error={fe("displayName")} required /><Input name="username" error={fe("username")} placeholder="Username" autoComplete="off" required /><Input name="email" error={fe("email")} type="email" placeholder="Email" /><Input name="phone" error={fe("phone")} placeholder="Phone" /><Input name="password" type="password" autoComplete="new-password" placeholder="Password (at least 8 characters)" aria-label="Password (at least 8 characters)" minLength={8} required error={fe("password")} /><Select name="roleId" required error={fe("roleId")} onChange={(event) => setRoleId(event.target.value)}><option value="">Select role</option>{roles.map((role) => <option key={role.id} value={role.id}>{role.name}</option>)}</Select><Input name="maxDevices" error={fe("maxDevices")} type="number" min="1" max="10" defaultValue="6" /><Input name="expiresAt" error={fe("expiresAt")} type="date" aria-label="Account expiry" /></div><CompanyGrantsMatrix companies={companies} role={roles.find((role) => role.id === roleId)} /><PartnerGrantsMatrix partners={partners} role={roles.find((role) => role.id === roleId)} editorRoleKeys={editorRoleKeys} /><CreateRightsToggles key={roleId} roleHeld={roles.find((role) => role.id === roleId)?.createHeld ?? []} editorHolds={editorCreateHolds} />{!["superadmin","admin","manager"].includes(roles.find((role) => role.id === roleId)?.key ?? "") ? <AssignmentMatrix sites={assignableSites} groups={assignableGroups} /> : null}{state.message ? <p className={`mt-2 text-xs ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null}<FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Creating" : "Create user"}</Button></FormFooter></form></>;
}

export function UserForm(props: Parameters<typeof UserFormBody>[0]) {
  return <FormModal trigger="Add user" title="Create user" size="xl"><UserFormBody {...props} /></FormModal>;
}
