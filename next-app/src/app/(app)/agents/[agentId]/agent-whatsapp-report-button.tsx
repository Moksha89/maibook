"use client";

import { useActionState, useContext, useEffect, useRef, useState } from "react";
import { CheckCircle2, LoaderCircle, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { ModalCloseContext } from "@/components/ui/modal-context";
import { toast } from "@/components/ui/toast";
import { WhatsAppGlyph } from "../../whatsapp/module/connection-control";
import { agentScopeStatusAction, sendAgentScopeWhatsAppAction, type AgentScopeResult, type AgentScopeStatus } from "./whatsapp-actions";

export type ScopeButtonKind = "company" | "id" | "companies" | "ids";
interface Props { /** Smaller icon for the stacked ID lines of a Self company. */ small?: boolean; kind: ScopeButtonKind; agentId: string; agentName: string; companyId?: string; identifierId?: string; label?: string }

function Body({ kind, agentId, companyId, identifierId }: Props) {
  const bulk = kind === "companies" || kind === "ids";
  const [status, setStatus] = useState<AgentScopeStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [result, action, pending] = useActionState<AgentScopeResult | null, FormData>(sendAgentScopeWhatsAppAction, null);

  useEffect(() => {
    const form = new FormData();
    form.set("kind", kind);
    form.set("agentId", agentId);
    if (companyId) form.set("companyId", companyId);
    if (identifierId) form.set("identifierId", identifierId);
    agentScopeStatusAction(form).then(setStatus).catch((error: unknown) => setStatusError(error instanceof Error ? error.message : "WhatsApp status unavailable"));
  }, [kind, agentId, companyId, identifierId]);

  // Close the pop-up as soon as the send finishes; the outcome ("5 sent, 1 failed", "Sent to …") is shown as a toast.
  const close = useContext(ModalCloseContext);
  const handled = useRef<AgentScopeResult | null>(null);
  useEffect(() => {
    if (!result || handled.current === result) return;
    handled.current = result;
    toast(result.message, result.status === "success" ? "success" : "error");
    close?.();
  }, [result, close]);

  const sent = result?.status === "success";
  const blocked = statusError ?? (status && !status.ready ? status.state : null);
  const empty = status ? status.count === 0 : false;
  return <form action={action} autoComplete="off" className="grid gap-2 text-xs">
    <input type="hidden" name="kind" value={kind} />
    <input type="hidden" name="agentId" value={agentId} />
    {companyId ? <input type="hidden" name="companyId" value={companyId} /> : null}
    {identifierId ? <input type="hidden" name="identifierId" value={identifierId} /> : null}
    <input type="hidden" name="key" value={key} />
    {bulk ? <input type="hidden" name="confirm" value="1" /> : null}
    {status ? <>
      {status.phoneMasked ? <p className="text-xs text-[#152235]">WhatsApp number <span className="font-semibold tabular-nums">{status.phoneMasked}</span></p> : <p className="text-[#b42318]">No WhatsApp number saved</p>}
      {bulk ? <p className="rounded-md bg-[#fff8e1] px-2 py-1.5 font-semibold text-[#59400f]">{empty ? "No entries to send." : `This will send ${status.count} report${status.count === 1 ? "" : "s"}${status.phoneMasked ? ` to ${status.phoneMasked}` : ""}.`}{status.skipped ? <span className="block font-normal text-[#647386]">{status.skipped} with no entries will be skipped.</span> : null}</p> : empty ? <p className="text-[#b42318]">No entries to send.</p> : null}
    </> : statusError ? null : <p className="flex items-center gap-1.5 text-[#647386]"><LoaderCircle className="size-3.5 animate-spin" />Checking WhatsApp…</p>}
    {blocked ? <p className="flex items-center gap-1.5 text-[#b42318]"><XCircle className="size-3.5" />{blocked}</p> : null}
    {result ? <p className={`flex items-center gap-1.5 ${sent ? "text-[#067647]" : "text-[#b42318]"}`}>{sent ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}{result.message}</p> : null}
    <div className="flex justify-end gap-2"><Button type="button" size="xs" variant="secondary" onClick={() => close?.()} disabled={pending}>Cancel</Button><Button type="submit" size="xs" disabled={!status?.ready || !status.phone || empty || pending || sent} loading={pending} icon={WhatsAppGlyph}>{sent ? "Sent" : bulk ? `Confirm & send${status && !empty ? ` ${status.count}` : ""}` : "Submit"}</Button></div>
  </form>;
}

const titles: Record<ScopeButtonKind, string> = { company: "company report", id: "ID report", companies: "all company reports", ids: "all ID reports" };

/** WhatsApp icon of the Agents module: per company row, per ID row, and in the Companies / IDs tab headers (one report per company / ID). */
export function AgentWhatsAppReportButton(props: Props) {
  const size = props.small ? "!size-5 [&_svg]:!size-3" : "!size-7 [&_svg]:!size-3.5";
  return <FormModal compact size="sm" trigger={`Send ${titles[props.kind]} on WhatsApp`} title={`WhatsApp · ${props.agentName}${props.label ? ` · ${props.label}` : ""}`} triggerIcon={WhatsAppGlyph} triggerClassName={`${size} !bg-[#25d366] !text-white !ring-0 hover:!brightness-110`}><Body {...props} /></FormModal>;
}
