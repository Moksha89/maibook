"use client";

import Image from "next/image";
import { useRouter } from "next/navigation";
import { useContext, useEffect, useRef, useState } from "react";
import { LoaderCircle } from "lucide-react";

import { ActionButton } from "@/components/ui/action-button";
import { FormModal } from "@/components/ui/form-modal";
import { ModalCloseContext } from "@/components/ui/modal-context";
import { StatusBadge } from "@/components/ui/status-badge";
import { toast } from "@/components/ui/toast";
import { shouldInitiate, type ControlView } from "@/lib/whatsapp/connection";
import { connectionStateAction, linkedLoginAction, linkedLogoutAction, type ConnectionState } from "./actions";

const POLL_MS = 2000;

/** Multipart body (FormData), never text/plain: the server's ModSecurity blocks text/plain POSTs. */
function form(fields: Record<string, string> = {}) { const data = new FormData(); for (const [key, value] of Object.entries(fields)) data.set(key, value); data.set("_", "1"); return data; }

/** Pop-up body: initiates once, then polls; spinner until a QR exists, new image whenever the QR rotates, closes on Connected. */
function QrLogin({ initial }: { initial: ControlView }) {
  const close = useContext(ModalCloseContext);
  const router = useRouter();
  const [state, setState] = useState<ConnectionState | null>(null);
  const [failed, setFailed] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const apply = (next: ConnectionState) => {
      if (!alive) return;
      setState(next);
      setFailed(false);
      if (next.view.state === "connected") { toast("Connected."); router.refresh(); close?.(); return; }
      if (!started.current && shouldInitiate(next.view)) { started.current = true; linkedLoginAction(form()).then(apply).catch(() => { if (alive) setFailed(true); poll(); }); return; }
      timer = window.setTimeout(poll, POLL_MS);
    };
    const poll = () => { connectionStateAction(form({ provider: "baileys" })).then(apply).catch(() => { if (alive) { setFailed(true); timer = window.setTimeout(poll, POLL_MS); } }); };
    if (!started.current && shouldInitiate(initial)) { started.current = true; linkedLoginAction(form()).then(apply).catch(() => { if (alive) setFailed(true); poll(); }); }
    else poll();
    return () => { alive = false; if (timer) window.clearTimeout(timer); };
  }, [initial, close, router]);
  const qr = state?.qrDataUrl;
  return (
    <div className="grid min-h-[240px] place-items-center text-center">
      {qr ? <Image key={state?.qrKey ?? "qr"} src={qr} alt="WhatsApp QR" width={220} height={220} unoptimized className="mx-auto" /> : <LoaderCircle aria-label="Waiting for QR" className="size-6 animate-spin text-[#3b6ef5]" />}
      {state?.error || failed ? <p className="mt-2 text-xs text-[#b42318]">{state?.error ?? "Server not answering."}</p> : null}
    </div>
  );
}

/** Minimal WhatsApp glyph (speech bubble with handset), drawn in currentColor. */
export function WhatsAppGlyph({ className }: { className?: string; strokeWidth?: number }) {
  return <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor"><path d="M12 2.2a9.7 9.7 0 0 0-8.4 14.6L2.3 21.7l5-1.3A9.7 9.7 0 1 0 12 2.2Zm0 17.7a8 8 0 0 1-4.1-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8 8 0 1 1 12 19.9Zm4.4-6c-.2-.1-1.4-.7-1.7-.8-.2-.1-.4-.1-.5.1l-.8.9c-.1.2-.3.2-.5.1a6.6 6.6 0 0 1-3.3-2.9c-.2-.4.3-.4.8-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.5-.4h-.5a.9.9 0 0 0-.7.3 2.8 2.8 0 0 0-.9 2.1 4.9 4.9 0 0 0 1 2.6 11.2 11.2 0 0 0 4.3 3.8c1.6.7 2.2.7 3 .6a2.6 2.6 0 0 0 1.7-1.2 2.1 2.1 0 0 0 .2-1.2c-.1-.1-.3-.2-.5-.3Z" /></svg>;
}

export function ConnectionControl({ provider, view, canConnect, canDisconnect, iconTrigger = false }: { provider: "cloud" | "baileys"; view: ControlView; canConnect: boolean; canDisconnect: boolean; iconTrigger?: boolean }) {
  if (view.state === "connected") {
    return <div className="flex items-center gap-1.5">
      <StatusBadge tone="success">Connected</StatusBadge>
      {provider === "baileys" && view.logout && canDisconnect ? <ActionButton action={linkedLogoutAction} fields={{}} label="Logout" confirmMessage="Log out WhatsApp?" danger /> : null}
    </div>;
  }
  if (provider === "baileys" && view.login && canConnect) {
    return <div className="flex items-center gap-1.5">
      {view.state !== "disconnected" ? <StatusBadge tone={view.tone}>{view.label}</StatusBadge> : null}
      {iconTrigger
        ? <FormModal compact trigger="WhatsApp login" title="WhatsApp login" size="sm" triggerIcon={WhatsAppGlyph} triggerClassName="!bg-[#25d366] !text-white hover:!bg-[#1da851]"><QrLogin initial={view} /></FormModal>
        : <FormModal trigger="Login" title="WhatsApp login" size="sm"><QrLogin initial={view} /></FormModal>}
    </div>;
  }
  return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
}
