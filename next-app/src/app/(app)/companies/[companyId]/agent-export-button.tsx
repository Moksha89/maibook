"use client";

import { useActionState, useContext, useEffect, useRef, useState } from "react";
import { Download, FileImage, FileSpreadsheet, FileText, LoaderCircle, XCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { ModalCloseContext } from "@/components/ui/modal-context";
import { toast } from "@/components/ui/toast";
import { WhatsAppGlyph } from "../../whatsapp/module/connection-control";
import { agentWhatsAppStatusAction, sendAgentExportWhatsAppAction, type AgentWhatsAppResult, type AgentWhatsAppStatus } from "./whatsapp-actions";

export type ExportFormat = "png" | "pdf" | "csv";

function Body({ companyId, agentId, format, href }: { companyId: string; agentId: string; format: ExportFormat; href: string }) {
  const close = useContext(ModalCloseContext);
  const [choice, setChoice] = useState<"send" | null>(null);
  const [status, setStatus] = useState<AgentWhatsAppStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [key] = useState(() => crypto.randomUUID());
  const [result, action, pending] = useActionState<AgentWhatsAppResult | null, FormData>(sendAgentExportWhatsAppAction, null);

  useEffect(() => {
    if (choice !== "send" || status || statusError) return;
    const form = new FormData();
    form.set("companyId", companyId);
    form.set("agentId", agentId);
    agentWhatsAppStatusAction(form).then(setStatus).catch((error: unknown) => setStatusError(error instanceof Error ? error.message : "WhatsApp status unavailable"));
  }, [choice, status, statusError, companyId, agentId]);

  // Close the pop-up as soon as the send finishes, success or failure; the outcome is shown as a toast.
  const handled = useRef<AgentWhatsAppResult | null>(null);
  useEffect(() => {
    if (!result || handled.current === result) return;
    handled.current = result;
    toast(result.message, result.status === "success" ? "success" : "error");
    close?.();
  }, [result, close]);

  const blocked = statusError ?? (status && !status.ready ? status.state : null);
  if (choice !== "send") return <div className="grid grid-cols-2 gap-2 text-xs">
    <a href={href} download onClick={() => window.setTimeout(() => close?.(), 0)} className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md bg-[#eef2f7] font-medium text-[#152235] ring-1 ring-[#d5dbe6] hover:bg-[#e3e9f1]"><Download className="size-4" />Download</a>
    <Button type="button" size="sm" icon={WhatsAppGlyph} onClick={() => setChoice("send")}>Send to WhatsApp</Button>
  </div>;
  return <form action={action} autoComplete="off" className="grid gap-2 text-xs">
    <input type="hidden" name="companyId" value={companyId} />
    <input type="hidden" name="agentId" value={agentId} />
    <input type="hidden" name="format" value={format} />
    <input type="hidden" name="key" value={key} />
    {status ? (status.phoneMasked ? <p className="text-xs text-[#152235]">WhatsApp number <span className="font-semibold tabular-nums">{status.phoneMasked}</span></p> : <p className="text-[#b42318]">No WhatsApp number saved</p>) : statusError ? null : <p className="flex items-center gap-1.5 text-[#647386]"><LoaderCircle className="size-3.5 animate-spin" />Checking WhatsApp…</p>}
    {blocked ? <p className="flex items-center gap-1.5 text-[#b42318]"><XCircle className="size-3.5" />{blocked}</p> : null}
    <div className="flex justify-end gap-2"><Button type="button" size="xs" variant="secondary" onClick={() => close?.()} disabled={pending}>Cancel</Button><Button type="submit" size="xs" disabled={!status?.ready || !status.phone || pending} loading={pending} icon={WhatsAppGlyph}>Submit</Button></div>
  </form>;
}

const FORMATS = {
  png: { icon: FileImage, label: "Export PNG image", color: "!bg-[#9c27b0]" },
  pdf: { icon: FileText, label: "Export PDF", color: "!bg-[#f44336]" },
  csv: { icon: FileSpreadsheet, label: "Export CSV (Excel)", color: "!bg-[#4caf50]" },
} as const;

/** PNG / PDF / CSV icon on the agent entries card: a small pop-up to either download the file or send that exact file on WhatsApp. */
export function AgentExportButton({ companyId, agentId, agentName, format, href }: { companyId: string; agentId: string; agentName: string; format: ExportFormat; href: string }) {
  const { icon, label, color } = FORMATS[format];
  return <FormModal compact size="sm" trigger={label} title={`${label} · ${agentName}`} triggerIcon={icon} triggerClassName={`!size-7 !text-white !ring-0 hover:!brightness-110 [&_svg]:!size-3.5 ${color}`}><Body companyId={companyId} agentId={agentId} format={format} href={href} /></FormModal>;
}
