"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, MessageSquare, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { updateSettlementRemarkAction } from "./actions";

/**
 * Remark icon for a settlement history row. Clicking it opens the remark box inline, inside the same table cell
 * (no extra row, no side panel). Empty = default "Settlement <ID>"; a custom remark replaces it.
 */
export function SettlementRemarkInline({ settlementId, label, initial, placeholder, editable }: { settlementId: string; label: string; initial: string; placeholder: string; editable: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(initial);
  const [pending, startTransition] = useTransition();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !editable) return;
    const data = new FormData();
    data.set("settlementId", settlementId);
    data.set("remarks", value.trim());
    startTransition(async () => {
      const result = await updateSettlementRemarkAction(data);
      if (result.status === "success") { toast(result.message ?? "Remark saved."); setOpen(false); router.refresh(); }
      else toast(result.message ?? "The remark could not be saved.", "error");
    });
  }
  const icon = <Button type="button" size="xs" iconOnly icon={MessageSquare} variant="secondary" aria-label={`Remark for ${label}`} aria-expanded={open} title={initial || placeholder}
    className={`!size-6 [&_svg]:!size-3 ${initial ? "!text-[#8a6012]" : ""}`} onClick={() => setOpen(!open)} />;
  if (!open) return icon;
  if (!editable) return <span className="inline-flex items-center gap-1">{icon}<span className="text-[11px] text-[#647386]">{initial || placeholder}</span></span>;
  return <form autoComplete="off" onSubmit={submit} className="inline-flex items-center gap-1">
    <input autoComplete="off" autoFocus aria-label={`Remark for ${label}`} placeholder={placeholder} value={value} maxLength={500} onChange={(event) => setValue(event.target.value.toUpperCase())} disabled={pending} className="h-7 w-44 rounded-full border border-[#d5dbe6] bg-white px-3 text-xs outline-none focus:border-[#3b5fd4]" />
    <Button type="submit" size="xs" iconOnly icon={Check} loading={pending} aria-label="Save remark" title="Save remark" disabled={pending} className="!size-6 !bg-[#ffc107] !text-[#111] !ring-0 hover:!brightness-110 [&_svg]:!size-3" />
    <Button type="button" size="xs" iconOnly icon={X} variant="secondary" aria-label="Cancel" title="Cancel" disabled={pending} onClick={() => { setValue(initial); setOpen(false); }} className="!size-6 [&_svg]:!size-3" />
  </form>;
}
