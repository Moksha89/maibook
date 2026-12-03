"use client";

import { useState } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import {
  CAPABILITY_LABELS, GRANT_ACTIONS, GRANT_RESOURCES, capabilityViewKey, grantsForPreset, hasAnyGrant, normalizeGrants, presetOf,
  type CapabilityKey, type GrantPreset, type GrantSet,
} from "@/lib/auth/company-grants";
import type { GrantSet as PartnerGrantSet } from "@/lib/auth/partner-grants";

export type RoleOption = { id: string; name: string; key: string; ceiling: GrantSet; /** Create rights (companies / sites / upline groups) the role itself already includes. */ createHeld?: string[]; /** The same role ceiling for the per-partner toggles. */ partnerCeiling?: PartnerGrantSet };

type Row = { mode: GrantPreset; custom: GrantSet };

const RESOURCE_LABEL = { entries: "Entries", settlements: "Settlements", reports: "Reports", expenses: "Expenses", agents: "Agents", identifiers: "IDs", company: "Company" } as const;

/** Grants as the form must send them: modes resolved against the role ceiling, companies with nothing left dropped. */
function effective(row: Row | undefined, ceiling: GrantSet): GrantSet {
  if (!row || row.mode === "NONE") return grantsForPreset("NONE", ceiling);
  return row.mode === "CUSTOM" ? normalizeGrants(row.custom, ceiling) : grantsForPreset(row.mode, ceiling);
}

/**
 * Per-company access matrix for the user create/edit forms: one compact row per company (None / Read only / Full access / Custom),
 * each expandable into the entries / settlements / reports toggles and the expense, agent, ID and company-edit rights. Toggles above the chosen role's ceiling are disabled, and an action
 * needs its view toggle. The server re-applies the same rules (src/lib/auth/company-grants.ts), so this is convenience, not the control.
 */
export function CompanyGrantsMatrix({ companies, role, initial = {} }: { companies: { id: string; name: string }[]; role: RoleOption | undefined; initial?: Record<string, GrantSet> }) {
  const ceiling = role?.ceiling ?? grantsForPreset("FULL");
  const [rows, setRows] = useState<Record<string, Row>>(() => Object.fromEntries(Object.entries(initial).map(([companyId, grants]) => {
    const mode = presetOf(grants, ceiling);
    return [companyId, { mode, custom: grants }];
  })));
  const [open, setOpen] = useState<Record<string, boolean>>({});

  if (role?.key === "superadmin") {
    return <div className="mt-3 rounded-md border p-2 text-xs text-[#647386]">SuperAdmin sees and can do everything in every company. No per-company access is needed.</div>;
  }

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
      <input type="hidden" name="companyGrants" value={JSON.stringify(payload)} />
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold">Company access <span className="font-normal text-[#647386]">({granted} of {companies.length} companies)</span></span>
        <label className="flex items-center gap-1.5 text-[11px] text-[#647386]">Set all
          <select aria-label="Set all companies" className="h-7 rounded border border-[#d5dbe6] bg-white px-1 text-xs text-[#152235]" value="" onChange={(event) => { if (event.target.value) setAll(event.target.value as Exclude<GrantPreset, "CUSTOM">); }}>
            <option value="">Choose…</option><option value="NONE">None</option><option value="READ_ONLY">Read only</option><option value="FULL">Full access</option>
          </select>
        </label>
      </div>
      <div className="max-h-72 overflow-y-auto rounded border">
        {companies.length === 0 ? <p className="p-2 text-xs text-[#647386]">No companies yet.</p> : null}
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
                <div className="grid gap-x-4 gap-y-2 border-t bg-white px-3 py-2 sm:grid-cols-3 lg:grid-cols-4">
                  {GRANT_RESOURCES.map((resource) => (
                    <div key={resource}>
                      <p className="mb-0.5 text-[11px] font-bold uppercase tracking-wide text-[#647386]">{RESOURCE_LABEL[resource]}</p>
                      {GRANT_ACTIONS[resource].map((action) => {
                        const key = `${resource}_${action}` as CapabilityKey;
                        const aboveRole = !ceiling[key];
                        const needsView = action !== "view" && !grants[capabilityViewKey(key)];
                        return (
                          <label key={key} className={`flex items-center gap-1.5 text-xs ${aboveRole ? "text-[#a0aab6]" : ""}`} title={aboveRole ? (key === "reports_send" ? `Turn on "Send WhatsApp reports" for ${role?.name ?? "this role"} under Role switches first` : `The ${role?.name ?? "selected"} role never allows this`) : needsView ? "Turn View on first" : undefined}>
                            <input type="checkbox" checked={grants[key]} disabled={aboveRole} onChange={(event) => toggle(company.id, key, event.target.checked)} />
                            {CAPABILITY_LABELS[key]}{aboveRole ? (key === "reports_send" ? " (role switch off)" : " (not for this role)") : ""}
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
      <p className="mt-1 text-[11px] text-[#647386]">None = the company is hidden. Read only = view and download. Full access = everything the role allows (incl. entry deletes and Send WhatsApp when the role has them). Tick individual boxes for a Custom set.</p>
    </div>
  );
}
