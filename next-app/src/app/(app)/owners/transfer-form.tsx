"use client";

import { useState } from "react";
import { useModalAction } from "@/components/ui/use-modal-action";
import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { Input, Select } from "@/components/ui/input";
import { FormFooter } from "@/components/ui/form-footer";
import { SegmentedToggle } from "@/components/ui/toggle";
import type { ActionState } from "@/lib/actions/types";
import { partnerTransferEnds, partnerTransferSide, type PartnerTransferSide } from "@/lib/services/partner-entries";
import { createOwnerTransferAction, updateOwnerTransferAction } from "./actions";

const label = "text-[11px] font-semibold text-[#3b4d63]";
const field = "mt-0.5 !text-xs [&_input]:!h-7 [&_select]:!h-7 [&_select]:!text-xs";

type Partner = { id: string; name: string };

type TransferFormProps = {
  partners: Partner[];
  /** When set (a partner's Entries tab), this partner is fixed and the other partner is chosen below. */
  defaultFromId?: string;
  entry?: { id: string; fromOwnerId: string; toOwnerId: string; amount: string; remarks: string; direction?: string };
};

/**
 * Hook and field state live inside FormModal so useModalAction receives the close context,
 * and so a fresh mount on the next open resets the fields (Outbound, empty amount and remarks).
 */
export function TransferForm(props: TransferFormProps) {
  const editing = Boolean(props.entry);
  return (
    <FormModal compact={editing} size="sm" trigger={editing ? "Edit" : "Internal transfer"} title={editing ? "Edit transfer" : "Internal transfer"} triggerClassName={editing ? "!size-7 [&_svg]:!size-3.5" : undefined}>
      <TransferFormBody {...props} />
    </FormModal>
  );
}

function TransferFormBody({ partners, defaultFromId, entry }: TransferFormProps) {
  const actionFn = entry ? updateOwnerTransferAction : createOwnerTransferAction;
  const [state, action, pending] = useModalAction(actionFn, {} as ActionState);
  const selfLocked = Boolean(defaultFromId);
  const initialSelf = defaultFromId ?? entry?.fromOwnerId ?? "";
  const initialOther = entry
    ? (defaultFromId ? (entry.fromOwnerId === defaultFromId ? entry.toOwnerId : entry.fromOwnerId) : entry.toOwnerId)
    : "";
  const initialSide: PartnerTransferSide = defaultFromId && entry
    ? (entry.direction ? partnerTransferSide(entry.direction) : (entry.fromOwnerId === defaultFromId ? "OUTBOUND" : "INBOUND"))
    : "OUTBOUND";
  const [selfId, setSelfId] = useState(initialSelf);
  const [otherId, setOtherId] = useState(initialOther);
  const [side, setSide] = useState<PartnerTransferSide>(initialSide);
  const ends = selfId && otherId ? partnerTransferEnds(selfId, otherId, side) : { fromOwnerId: "", toOwnerId: "" };
  const otherOptions = partners.filter((partner) => partner.id !== selfId);
  const selfOptions = partners.filter((partner) => partner.id !== otherId);
  const showSide = Boolean(selfId && otherId);

  function changeSelf(next: string) {
    setSelfId(next);
    if (next && next === otherId) setOtherId("");
  }

  function changeOther(next: string) {
    setOtherId(next);
    if (next && next === selfId) setSelfId(selfLocked ? selfId : "");
  }

  return (
    <form autoComplete="off" action={action} className="text-xs">
      {entry ? <input type="hidden" name="entryId" value={entry.id} /> : null}
      <input type="hidden" name="fromOwnerId" value={ends.fromOwnerId} />
      <input type="hidden" name="toOwnerId" value={ends.toOwnerId} />
      {selfLocked ? null : (
        <label className={`${label} mb-2 block`}>Partner
          <Select className={field} required value={selfId} onChange={(event) => changeSelf(event.target.value)}>
            <option value="" disabled>Partner</option>
            {selfOptions.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
          </Select>
        </label>
      )}
      <label className={`${label} block`}>{selfLocked ? "Partner" : "Other partner"}
        <Select className={field} required value={otherId} onChange={(event) => changeOther(event.target.value)}>
          <option value="" disabled>{selfLocked ? "Partner" : "Other partner"}</option>
          {otherOptions.map((partner) => <option key={partner.id} value={partner.id}>{partner.name}</option>)}
        </Select>
      </label>
      {showSide ? (
        <label className={`${label} mt-2 block`}>Direction
          <div className="mt-0.5">
            <SegmentedToggle name="transferSide" label="Direction" size="xs" className="w-fit" value={side} onChange={(value) => setSide(value === "INBOUND" ? "INBOUND" : "OUTBOUND")} submitOnChange={false} options={[{ value: "OUTBOUND", label: "Outbound" }, { value: "INBOUND", label: "Inbound" }]} />
          </div>
        </label>
      ) : null}
      <label className={`${label} mt-2 block`}>Amount<Input name="amount" type="number" min={1} step="1" className={field} required defaultValue={entry?.amount} /></label>
      <label className={`${label} mt-2 block`}>Remarks<Input name="remarks" uppercase className={field} defaultValue={entry?.remarks} /></label>
      {state.message ? <p className={`mt-1.5 text-[11px] ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null}
      <FormFooter className="!mt-2"><Button type="submit" size="sm" disabled={pending || !ends.fromOwnerId || !ends.toOwnerId}>{pending ? "Saving" : "Save"}</Button></FormFooter>
    </form>
  );
}
