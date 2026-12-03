"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import {
  CAPABILITY_LABELS, GRANT_ACTIONS, GRANT_RESOURCES, RESOURCE_LABEL, capabilityViewKey, grantsForPreset, hasAnyGrant, normalizeGrants, partnerGrantsManageable, presetOf,
  type CapabilityKey, type GrantPreset, type GrantSet,
} from "@/lib/auth/partner-grants";
import type { RoleOption } from "./company-grants-matrix";


type Row = { mode: GrantPreset; custom: GrantSet };


/** Grants as the form must send them: modes resolved against the role ceiling, companies with nothing left dropped. */
function effective(row: Row | undefined, ceiling: GrantSet): GrantSet {
  if (!row || row.mode === "NONE") return grantsForPreset("NONE", ceiling);
  return row.mode === "CUSTOM" ? normalizeGrants(row.custom, ceiling) : grantsForPreset(row.mode, ceiling);
}

/**
 * Per-partner (owner / business partner) access matrix, the twin of the company matrix: one row per partner (None / Read only / Full access /
 * Custom), each expandable into the partner / entries / reports toggles. Same rules (role ceiling, action needs view), re-applied on the server.
 */
export function PartnerGrantsMatrix({ partners: companies, role, editorRoleKeys, initial = {} }: { partners: { id: string; name: string }[]; role: RoleOption | undefined; /** Role keys of the signed-in editor. */ editorRoleKeys: readonly string[]; initial?: Record<string, GrantSet> }) {
  const ceiling = role?.partnerCeiling ?? grantsForPreset("FULL");
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(Object.entries(initial).map(([companyId, grants]) => {
    const mode = presetOf(grants, ceiling);
    return [companyId, { mode, custom: grants }];
  })));
  const [open, setOpen] = useState<Record<string, boolean>>({});

  // Shown only when an Admin / SuperAdmin edits an ADMIN user; for every other target role (Employee, Manager, custom roles) nothing is rendered and no
  // `partnerGrants` field is sent. The server refuses it anyway.
  if (!role || !partnerGrantsManageable(editorRoleKeys, [role.key])) return null;

  const grantsOf = (companyId: string) => effective(rows[companyId], ceiling);
  const setPreset = (companyId: string, mode: GrantPreset) => {
    if (mode === "CUSTOM") {
      // Custom: start from what is on now (Read only when nothing is) and open the toggles.
      setRows((current) => { const now = effective(current[companyId], ceiling); return { ...current, [companyId]: { mode: "CUSTOM", custom: hasAnyGrant(now) ? now : grantsForPreset("READ_ONLY", ceiling) } }; });
      setOpen((current) => ({ ...current, [companyId]: true }));
      return;
    }
    setRows((current) => ({ ...current, [companyId]: { mode, custom: grantsForPreset(mode, ceiling) } }));
  };
  const toggle = (companyId: string, key: CapabilityKey, value: boolean) => setRows((current) => {
    const next: GrantSet = { ...effective(current[companyId], ceiling), [key]: value };
    // An action needs its view toggle: turning view off clears the actions, turning an action on turns view on.
    const view = capabilityViewKey(key);
    if (key === view && !value) for (const other of Object.keys(next) as CapabilityKey[]) if (capabilityViewKey(other) === view) next[other] = false;
    if (key !== view && value) next[view] = true;
    const clean = normalizeGrants(next, ceiling);
    return { ...current, [companyId]: { mode: presetOf(clean, ceiling), custom: clean } };
  });
  const setAll = (mode: Exclude<GrantPreset, "CUSTOM">) => setRows(Object.fromEntries(companies.map((company) => [company.id, { mode, custom: grantsForPreset(mode, ceiling) }])));

  const payload = Object.fromEntries(companies.flatMap((company) => { const grants = grantsOf(company.id); return hasAnyGrant(grants) ? [[company.id, grants]] : []; }));
  const granted = Object.keys(payload).length;

  return (
    <div className="mt-3 rounded-md border p-2">
      <input type="hidden" name="partnerGrants" value={JSON.stringify(payload)} />
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold">Partner access <span className="font-normal text-[#647386]">({granted} of {companies.length} partners)</span></span>
        <label className="flex items-center gap-1.5 text-[11px] text-[#647386]">Set all
          <select aria-label="Set all partners" className="h-7 rounded border border-[#d5dbe6] bg-white px-1 text-xs text-[#152235]" value="" onChange={(event) => { if (event.target.value) setAll(event.target.value as Exclude<GrantPreset, "CUSTOM">); }}>
            <option value="">Choose…</option><option value="NONE">None</option><option value="READ_ONLY">Read only</option><option value="FULL">Full access</option>
          </select>
        </label>
      </div>
      <div className="max-h-72 overflow-y-auto rounded border">
        {companies.length === 0 ? <p className="p-2 text-xs text-[#647386]">No partners yet.</p> : null}
        {companies.map((company, index) => {
          const grants = grantsOf(company.id);
          const mode: GrantPreset = rows[company.id]?.mode === "CUSTOM" ? "CUSTOM" : presetOf(grants, ceiling);
          const expanded = Boolean(open[company.id]);
          return (
            <div key={company.id} className={index ? "border-t" : ""}>
              <div className="flex items-center gap-2 bg-[#fafbfc] px-2 py-1">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs font-medium" onClick={() => setOpen((current) => ({ ...current, [company.id]: !current[company.id] }))} aria-expanded={expanded} aria-label={`${expanded ? "Hide" : "Show"} ${company.name} permissions`}>
                  {expanded ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}<span className="truncate">{company.name}</span>
                </button>
                <select aria-label={`${company.name} access`} className={`h-7 rounded border bg-white px-1 text-xs ${mode === "NONE" ? "border-[#d5dbe6] text-[#647386]" : mode === "FULL" ? "border-[#16794b] text-[#16794b]" : mode === "READ_ONLY" ? "border-[#2563eb] text-[#2563eb]" : "border-[#a97819] text-[#a97819]"}`} value={mode} onChange={(event) => setPreset(company.id, event.target.value as GrantPreset)}>
                  <option value="NONE">None</option><option value="READ_ONLY">Read only</option><option value="FULL">Full access</option><option value="CUSTOM">Custom</option>
                </select>
              </div>
              {expanded ? (
                <div className="grid gap-x-4 gap-y-1 border-t bg-white px-3 py-2 sm:grid-cols-3">
                  {GRANT_RESOURCES.map((resource) => (
                    <div key={resource}>
                      <p className="mb-0.5 text-[11px] font-bold uppercase tracking-wide text-[#647386]">{RESOURCE_LABEL[resource]}</p>
                      {GRANT_ACTIONS[resource].map((action) => {
                        const key = `${resource}_${action}` as CapabilityKey;
                        const aboveRole = !ceiling[key];
                        const needsView = action !== "view" && !grants[capabilityViewKey(key)];
                        return (
                          <label key={key} className={`flex items-center gap-1.5 text-xs ${aboveRole ? "text-[#a0aab6]" : ""}`} title={aboveRole ? `The ${role?.name ?? "selected"} role never allows this` : needsView ? "Turn View on first" : undefined}>
                            <input type="checkbox" checked={grants[key]} disabled={aboveRole} onChange={(event) => toggle(company.id, key, event.target.checked)} />
                            {CAPABILITY_LABELS[key]}{aboveRole ? " (not for this role)" : ""}
                          </label>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="mt-1 text-[11px] text-[#647386]">Partners the user reaches through their companies stay visible regardless (company-derived access is added to these grants). None = no direct grant. Read only = view and download. Full access = everything the role allows. Tick individual boxes for a Custom set. Partner money rows still only count companies the user can see.</p>
    </div>
  );
}
