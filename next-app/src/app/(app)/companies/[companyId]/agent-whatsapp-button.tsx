"use client";

import { useActionState, useEffect, useState } from "react";
import { CheckCircle2, ImageIcon, Images, LoaderCircle, MessageSquareText, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { Input } from "@/components/ui/input";
import { SegmentedToggle } from "@/components/ui/toggle";
import { WhatsAppGlyph } from "../../whatsapp/module/connection-control";
import { agentWhatsAppStatusAction, sendAgentReportWhatsAppAction, type AgentWhatsAppResult, type AgentWhatsAppStatus } from "./whatsapp-actions";

const MODES = [
  { value: "text", label: "Text only", icon: MessageSquareText },
  { value: "image", label: "Image only", icon: ImageIcon },
  { value: "both", label: "Text + image", icon: Images },
];

function Body({ companyId, agentId }: { companyId: string; agentId: string }) {
  const [status, setStatus] = useState<AgentWhatsAppStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [mode, setMode] = useState("both");
  const [key] = useState(() => crypto.randomUUID());
  const [result, action, pending] = useActionState<AgentWhatsAppResult | null, FormData>(sendAgentReportWhatsAppAction, null);

  useEffect(() => {
    const form = new FormData();
    form.set("companyId", companyId);
    form.set("agentId", agentId);
    agentWhatsAppStatusAction(form).then(setStatus).catch((error: unknown) => setStatusError(error instanceof Error ? error.message : "WhatsApp status unavailable"));
  }, [companyId, agentId]);

  const sent = result?.status === "success";
  const blocked = statusError ?? (status && !status.ready ? status.state : null);
  return <form action={action} autoComplete="off" className="grid gap-2 text-xs">
    <input type="hidden" name="companyId" value={companyId} />
    <input type="hidden" name="agentId" value={agentId} />
    <input type="hidden" name="key" value={key} />
    <SegmentedToggle name="mode" label="Send" size="xs" className="w-full" value={mode} onChange={setMode} submitOnChange={false} options={MODES} />
    {status ? <div className="flex items-center gap-2">
      <Input name="recipient" defaultValue={status.phone ?? ""} placeholder="WhatsApp number" inputMode="tel" aria-label="WhatsApp number" title="WhatsApp number" className="h-8 flex-1 text-xs" />
      {!status.phone && status.canSavePhone ? <label className="flex shrink-0 items-center gap-1 text-[11px] text-[#53657a]" title="Save this number to the agent"><input type="checkbox" name="savePhone" value="1" defaultChecked />Save</label> : null}
    </div> : statusError ? null : <p className="flex items-center gap-1.5 text-[#647386]"><LoaderCircle className="size-3.5 animate-spin" />Checking WhatsApp…</p>}
    {blocked ? <p className="flex items-center gap-1.5 text-[#b42318]"><XCircle className="size-3.5" />{blocked}</p> : null}
    {result ? <p className={`flex items-center gap-1.5 ${sent ? "text-[#067647]" : "text-[#b42318]"}`}>{sent ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}{result.message}</p> : null}
    <div className="flex justify-end"><Button type="submit" size="xs" disabled={!status?.ready || pending || sent} loading={pending} icon={WhatsAppGlyph}>{sent ? "Sent" : "Send"}</Button></div>
  </form>;
}

/** WhatsApp icon beside the PNG / PDF / CSV exports: sends this agent's entries summary and/or the PNG export. */
export function AgentWhatsAppButton({ companyId, agentId, agentName }: { companyId: string; agentId: string; agentName: string }) {
  return <FormModal compact size="sm" trigger="Send on WhatsApp" title={`WhatsApp · ${agentName}`} triggerIcon={WhatsAppGlyph} triggerClassName="!size-7 !bg-[#25d366] !text-white !ring-0 hover:!brightness-110 [&_svg]:!size-3.5"><Body companyId={companyId} agentId={agentId} /></FormModal>;
}
