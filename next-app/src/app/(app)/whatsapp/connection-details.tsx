"use client";

import { useEffect, useRef, useState } from "react";
import { EllipsisVertical } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Kebab menu beside the WhatsApp login icon: the read-only details that used to sit in the Primary connection card. */
export function ConnectionDetails({ status, delivery, phone, lastConnected, lastError }: { status: string; delivery: boolean; phone: string | null; lastConnected: string; lastError: string | null }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (box.current && !box.current.contains(event.target as Node)) setOpen(false); };
    const key = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", key); };
  }, [open]);
  return <div ref={box} className="relative">
    <Button size="xs" iconOnly variant="secondary" icon={EllipsisVertical} aria-label="Connection details" title="Connection details" aria-expanded={open} aria-haspopup="dialog" onClick={() => setOpen((value) => !value)} />
    {open ? <div role="dialog" aria-label="Connection details" className="absolute right-0 top-9 z-40 w-64 rounded-lg border bg-white p-3 text-xs shadow-lg">
      <dl className="space-y-1.5">
        <div className="flex justify-between gap-3"><dt className="text-[#647386]">Status</dt><dd className="font-semibold">{status}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[#647386]">Delivery</dt><dd className="font-semibold">{delivery ? "Enabled" : "Off"}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[#647386]">Phone</dt><dd className="font-mono">{phone || "-"}</dd></div>
        <div className="flex justify-between gap-3"><dt className="text-[#647386]">Last connected</dt><dd>{lastConnected || "Never"}</dd></div>
      </dl>
      {lastError ? <p className="mt-2 rounded-md bg-[#fff4e5] p-2 text-[#8a4b08]">{lastError}</p> : null}
    </div> : null}
  </div>;
}
