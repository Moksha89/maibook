"use client";

import { useActionState, useContext, useEffect, useRef, useState } from "react";
import { CheckCircle2, LoaderCircle, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { ModalCloseContext } from "@/components/ui/modal-context";
import { toast } from "@/components/ui/toast";
import { WhatsAppGlyph } from "../../whatsapp/module/connection-control";
import { partnerWhatsAppStatusAction, sendPartnerWhatsAppAction, type PartnerWhatsAppResult, type PartnerWhatsAppStatus } from "./whatsapp-actions";

function Body({ ownerId }: { ownerId: string }) {
  const [status, setStatus] = useState<PartnerWhatsAppStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [result, action, pending] = useActionState<PartnerWhatsAppResult | null, FormData>(sendPartnerWhatsAppAction, null);

  useEffect(() => {
    const form = new FormData();
    form.set("ownerId", ownerId);
    partnerWhatsAppStatusAction(form).then(setStatus).catch((error: unknown) => setStatusError(error instanceof Error ? error.message : "WhatsApp status unavailable"));
  }, [ownerId]);

  const close = useContext(ModalCloseContext);
  const handled = useRef<PartnerWhatsAppResult | null>(null);
  useEffect(() => {
    if (!result || handled.current === result) return;
    handled.current = result;
    toast(result.message, result.status === "success" ? "success" : "error");
    close?.();
  }, [result, close]);

  const sent = result?.status === "success";
  const blocked = statusError ?? (status && !status.ready ? status.state : null);
  const empty = status ? status.count === 0 : false;
  // Display only: the number is never editable here; the server sends to the partner's saved number.
  return <form action={action} autoComplete="off" className="grid gap-2 text-xs">
    <input type="hidden" name="ownerId" value={ownerId} />
    <input type="hidden" name="key" value={key} />
    {status ? <>
      {status.phoneMasked ? <p className="text-xs text-[#152235]">WhatsApp number <span className="font-semibold tabular-nums">{status.phoneMasked}</span></p> : <p className="text-[#b42318]">No WhatsApp number saved</p>}
      {empty ? <p className="text-[#b42318]">No entries to send.</p> : null}
    </> : statusError ? null : <p className="flex items-center gap-1.5 text-[#647386]"><LoaderCircle className="size-3.5 animate-spin" />Checking WhatsApp…</p>}
    {blocked ? <p className="flex items-center gap-1.5 text-[#b42318]"><XCircle className="size-3.5" />{blocked}</p> : null}
    {result ? <p className={`flex items-center gap-1.5 ${sent ? "text-[#067647]" : "text-[#b42318]"}`}>{sent ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}{result.message}</p> : null}
    <div className="flex justify-end gap-2"><Button type="button" size="xs" variant="secondary" onClick={() => close?.()} disabled={pending}>Cancel</Button><Button type="submit" size="xs" disabled={!status?.ready || !status.phone || empty || pending || sent} loading={pending} icon={WhatsAppGlyph}>{sent ? "Sent" : "Submit"}</Button></div>
  </form>;
}

/** WhatsApp icon in the partner page header: sends the partner report to the partner's saved number. */
export function PartnerWhatsAppButton({ ownerId, ownerName }: { ownerId: string; ownerName: string }) {
  return <FormModal compact size="sm" trigger="Send partner report on WhatsApp" title={`WhatsApp · ${ownerName}`} triggerIcon={WhatsAppGlyph} triggerClassName="!size-7 [&_svg]:!size-3.5 !bg-[#25d366] !text-white !ring-0 hover:!brightness-110"><Body ownerId={ownerId} /></FormModal>;
}
