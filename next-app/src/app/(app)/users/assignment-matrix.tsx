"use client";

import { useState } from "react";

import { Select } from "@/components/ui/input";
import type { AssignmentLevel } from "@/lib/auth/create-rights";

export type AssignableItem = { id: string; name: string; max: AssignmentLevel };

/**
 * Per-employee site / upline-group assignments (Add user, Edit user, user detail).
 * None = not assigned (the Employee cannot see that record). Read-only / Full are stored in user_site_access / user_upline_group_access.
 * Privileged roles ignore assignments, so this grid is only shown when the target is an Employee (or a custom role).
 */
export function AssignmentMatrix({ sites, groups, initialSites = {}, initialGroups = {} }: { sites: AssignableItem[]; groups: AssignableItem[]; initialSites?: Record<string, AssignmentLevel>; initialGroups?: Record<string, AssignmentLevel> }) {
  const [siteRows, setSiteRows] = useState<Record<string, AssignmentLevel | "">>(() => ({ ...initialSites }));
  const [groupRows, setGroupRows] = useState<Record<string, AssignmentLevel | "">>(() => ({ ...initialGroups }));
  const sitePayload = Object.fromEntries(Object.entries(siteRows).filter(([, level]) => level === "READ" || level === "FULL"));
  const groupPayload = Object.fromEntries(Object.entries(groupRows).filter(([, level]) => level === "READ" || level === "FULL"));
  return (
    <fieldset className="mt-3 rounded-md border p-2" data-testid="assignments">
      <legend className="px-1 text-xs font-semibold">Site and upline group assignments</legend>
      <input type="hidden" name="assignmentsPresent" value="1" />
      <input type="hidden" name="siteAssignments" value={JSON.stringify(sitePayload)} />
      <input type="hidden" name="groupAssignments" value={JSON.stringify(groupPayload)} />
      <p className="mb-2 text-[11px] text-[#647386]">An Employee only sees a site or group that is assigned here, and only if the matching access toggle is on. Full access lets them create, edit or deactivate inside it, subject to the create and manage toggles. Read-only is view only. Unassigned records stay hidden, even when they have company access. These rows are ignored for Managers, Admins and Super Admins.</p>
      <div className="grid gap-3 lg:grid-cols-2">
        <List title="Sites" items={sites} rows={siteRows} onChange={setSiteRows} empty="No sites you can assign." />
        <List title="Upline groups" items={groups} rows={groupRows} onChange={setGroupRows} empty="No upline groups you can assign." />
      </div>
    </fieldset>
  );
}

function List({ title, items, rows, onChange, empty }: { title: string; items: AssignableItem[]; rows: Record<string, AssignmentLevel | "">; onChange: (next: Record<string, AssignmentLevel | "">) => void; empty: string }) {
  return (
    <div>
      <p className="mb-1 text-[11px] font-bold uppercase tracking-wide text-[#647386]">{title}</p>
      {!items.length ? <p className="text-[11px] text-[#647386]">{empty}</p> : (
        <div className="max-h-56 overflow-auto rounded border">
          <table className="w-full text-left text-xs">
            <thead className="bg-[#fff4d7] text-[#59400f]"><tr><th className="px-2 py-1">Name</th><th className="px-2 py-1">Access</th></tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id} className="border-t">
                  <td className="px-2 py-1 font-medium">{item.name}</td>
                  <td className="px-2 py-1">
                    <Select compact value={rows[item.id] ?? ""} onChange={(event) => onChange({ ...rows, [item.id]: event.target.value as AssignmentLevel | "" })}>
                      <option value="">None</option>
                      <option value="READ">Read-only</option>
                      {item.max === "FULL" ? <option value="FULL">Full</option> : null}
                    </Select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
