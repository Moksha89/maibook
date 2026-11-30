"use client";

import { useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Check, MessageSquare } from "lucide-react";

import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { updateSettlementRemarkAction } from "./actions";

/** Compact remark icon that shows/hides the remark row rendered right under a settlement row. */
export function RemarkToggle({ rowId, label, hasCustom }: { rowId: string; label: string; hasCustom: boolean }) {
  const [open, setOpen] = useState(false);
  return <Button type="button" size="xs" iconOnly icon={MessageSquare} variant="secondary" aria-label={`Remark for ${label}`} aria-expanded={open} title="Remark"
    className={`!size-6 [&_svg]:!size-3 ${hasCustom ? "!text-[#8a6012]" : ""}`}
    onClick={() => { const row = document.getElementById(rowId); if (row) { row.hidden = !row.hidden; setOpen(!row.hidden); } }} />;
}

/** Inline remark editor for a posted settlement. Empty = default "Settlement <ID>". */
export function SettlementRemarkEditor({ settlementId, initial, placeholder }: { settlementId: string; initial: string; placeholder: string }) {
  const router = useRouter();
  const [value, setValue] = useState(initial);
  const [pending, startTransition] = useTransition();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData();
    data.set("settlementId", settlementId);
    data.set("remarks", value.trim());
    startTransition(async () => {
      const result = await updateSettlementRemarkAction(data);
      if (result.status === "success") { toast(result.message ?? "Remark saved."); router.refresh(); }
      else toast(result.message ?? "The remark could not be saved.", "error");
    });
  }
  return <form onSubmit={submit} className="flex items-center gap-1.5">
    <input aria-label="Remark" placeholder={placeholder} value={value} maxLength={500} onChange={(event) => setValue(event.target.value.toUpperCase())} disabled={pending} className="h-7 w-full max-w-md rounded-full border border-[#d5dbe6] bg-white px-3 text-xs outline-none focus:border-[#3b5fd4]" />
    <Button type="submit" size="xs" iconOnly icon={Check} loading={pending} aria-label="Save remark" title="Save remark" disabled={pending} className="!size-6 !bg-[#ffc107] !text-[#111] !ring-0 hover:!brightness-110 [&_svg]:!size-3" />
  </form>;
}
