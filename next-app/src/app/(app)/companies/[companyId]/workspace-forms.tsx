"use client";

import { useState } from "react";
import { useModalAction } from "@/components/ui/use-modal-action";
import { AutocompleteInput } from "@/components/ui/autocomplete-input";

import { LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { Input, Select } from "@/components/ui/input";
import { FormFooter } from "@/components/ui/form-footer";
import { modalField, modalLabel } from "@/components/ui/form-styles";
import type { ActionState } from "@/lib/actions/types";
import { assignShareholderAction, createManualUplineEntryAction, createShareholderAction, createUplineAction, createUplineGroupAction, distributeProfitAction, updateShareholderAction, updateUplineAction, updateUplineGroupAction } from "./actions";
import { DateRangePicker, istToday } from "@/components/ui/date-range-picker";

function Feedback({ state }: { state: ActionState }) { return state.message ? <p className={`mt-2 text-xs ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null; }

function UplineFormBody({ companyId }: { companyId: string }) {
  const [state, action, pending] = useModalAction(createUplineAction, {} as ActionState);
  return <><form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><input type="hidden" name="companyId" value={companyId} /><div className="grid gap-2 sm:grid-cols-[1fr_140px]"><Input uppercase name="name" placeholder="Upline name" required /><Input name="percentageRate" type="number" min="0" max="100" step="0.0001" placeholder="Rate %" required /></div><Feedback state={state} /><FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Add</Button></FormFooter></form></>;
}

export function UplineForm(props: Parameters<typeof UplineFormBody>[0]) {
  return <FormModal trigger="Add upline" title="Add upline"><UplineFormBody {...props} /></FormModal>;
}

/** `companies` (create only): the companies a toggle-only user may tie the new group to (Full access); the field is then required. */
export function UplineGroupFormBody({ group, companies }: { group?: { id: string; name: string }; companies?: { id: string; name: string }[] }) {
  const [state, action, pending] = useModalAction(group ? updateUplineGroupAction : createUplineGroupAction, {} as ActionState);
  return <form autoComplete="off" action={action} className="text-xs">{group ? <input type="hidden" name="groupId" value={group.id} /> : null}<label className={modalLabel}>Group name<Input uppercase name="name" defaultValue={group?.name} required autoFocus className={modalField} /></label>{!group && companies ? <label className={modalLabel}>Company<Select name="companyId" required defaultValue="" className={modalField}><option value="">Select company</option>{companies.map((company) => <option key={company.id} value={company.id}>{company.name}</option>)}</Select></label> : null}<Feedback state={state} /><FormFooter className="!mt-2"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{group ? "Save changes" : "Create"}</Button></FormFooter></form>;
}

export function UplineGroupForm() {
  return <FormModal compact size="sm" trigger="Add group" title="Create upline group"><UplineGroupFormBody /></FormModal>;
}

function ManualUplineEntryFormBody({ companyId, uplines }: { companyId: string; uplines: { id: string; name: string }[] }) {
  const [state, action, pending] = useModalAction(createManualUplineEntryAction, {} as ActionState);
  return <><form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><input type="hidden" name="companyId" value={companyId} /><div className="grid gap-2 sm:grid-cols-2"><Select name="uplineId"  required><option value="">Select upline</option>{uplines.map((upline) => <option key={upline.id} value={upline.id}>{upline.name}</option>)}</Select><Input name="amount" type="number" step="0.01" placeholder="Amount" required /><Input name="entryDate" type="date" defaultValue={new Date().toISOString().slice(0, 10)} required /><Input uppercase name="remarks" placeholder="Remarks" /></div><Feedback state={state} /><FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Post</Button></FormFooter></form></>;
}

export function ManualUplineEntryForm(props: Parameters<typeof ManualUplineEntryFormBody>[0]) {
  return <FormModal trigger="Manual entry" title="Manual upline entry"><ManualUplineEntryFormBody {...props} /></FormModal>;
}

function ShareholderFormBody({ companyId }: { companyId: string }) {
  const [state, action, pending] = useModalAction(createShareholderAction, {} as ActionState);
  return <><form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><input type="hidden" name="companyId" value={companyId} /><div className="grid gap-2 sm:grid-cols-2"><Input uppercase name="name" placeholder="Name" required /><Input name="percentage" type="number" min="0.0001" max="100" step="0.0001" placeholder="Share %" required /><Input name="phone" placeholder="Phone" /><Input name="email" type="email" placeholder="Email" /></div><Feedback state={state} /><FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Add</Button></FormFooter></form></>;
}

export function ShareholderForm(props: Parameters<typeof ShareholderFormBody>[0]) {
  return <FormModal trigger="Add shareholder" title="Add shareholder"><ShareholderFormBody {...props} /></FormModal>;
}

function AssignShareholderFormBody({ companyId, options }: { companyId: string; options: string[] }) {
  const [state, action, pending] = useModalAction(assignShareholderAction, {} as ActionState);
  const [name, setName] = useState("");
  return <form autoComplete="off" action={action} className="text-xs"><input type="hidden" name="companyId" value={companyId} /><div className="grid grid-cols-[minmax(0,1fr)_96px] items-start gap-2"><label className={modalLabel}>Shareholder<AutocompleteInput uppercase name="name" className={modalField} required options={options} value={name} onValueChange={setName} openUp={false} /></label><label className={modalLabel}>Share %<Input name="percentage" className={modalField} type="number" min="0.0001" max="100" step="0.0001" required /></label></div><Feedback state={state} /><FormFooter className="!mt-2"><Button type="submit" size="sm" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Assign</Button></FormFooter></form>;
}

export function AssignShareholderForm(props: Parameters<typeof AssignShareholderFormBody>[0]) {
  return <FormModal compact size="sm" trigger="Assign shareholder" title="Assign shareholder"><AssignShareholderFormBody {...props} /></FormModal>;
}

function ProfitDistributionFormBody({ companyId, initialIdempotencyKey }: { companyId: string; initialIdempotencyKey: string }) {
  const [state, action, pending] = useModalAction(distributeProfitAction, {} as ActionState);
  const today = istToday();
  return <><form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><input type="hidden" name="companyId" value={companyId} /><input type="hidden" name="idempotencyKey" value={state.data?.idempotencyKey ?? initialIdempotencyKey} /><DateRangePicker fromName="periodStart" toName="periodEnd" defaultFrom={`${today.slice(0, 8)}01`} defaultTo={today} required /><Feedback state={state} /><FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Distribute</Button></FormFooter></form></>;
}

export function ProfitDistributionForm(props: Parameters<typeof ProfitDistributionFormBody>[0]) {
  return <FormModal trigger="Distribute profit" title="Distribute settlement profit"><ProfitDistributionFormBody {...props} /></FormModal>;
}

export function EditUplineForm({ upline }: { upline: { id: string; name: string; percentageRate: string } }) {
  const [state, action, pending] = useModalAction(updateUplineAction, {} as ActionState);
  return <form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><input type="hidden" name="uplineId" value={upline.id} /><div className="grid gap-2 sm:grid-cols-[1fr_140px]"><Input uppercase name="name" defaultValue={upline.name} required /><Input name="percentageRate" type="number" min="0" max="100" step="0.0001" defaultValue={upline.percentageRate} required /></div><Feedback state={state} /><FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Save changes</Button></FormFooter></form>;
}

export function EditShareholderForm({ shareholder }: { shareholder: { id: string; name: string; percentage: string; phone: string | null; email: string | null } }) {
  const [state, action, pending] = useModalAction(updateShareholderAction, {} as ActionState);
  return <form autoComplete="off" action={action} className="rounded-lg border bg-white p-3"><input type="hidden" name="shareholderId" value={shareholder.id} /><div className="grid gap-2 sm:grid-cols-2"><Input uppercase name="name" defaultValue={shareholder.name} required /><Input name="percentage" type="number" min="0.0001" max="100" step="0.0001" defaultValue={shareholder.percentage} required /><Input name="phone" defaultValue={shareholder.phone ?? ""} placeholder="Phone" /><Input name="email" type="email" defaultValue={shareholder.email ?? ""} placeholder="Email" /></div><Feedback state={state} /><FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Save changes</Button></FormFooter></form>;
}
