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

/** Pop-up body: initiates once, then polls; spinner until a QR exists, new image whenever the QR rotates, closes on Connected. */
function QrLogin({ initial }: { initial: ControlView }) {
  const close = useContext(ModalCloseContext);
  const router = useRouter();
  const [state, setState] = useState<ConnectionState | null>(null);
  const started = useRef(false);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    const apply = (next: ConnectionState) => {
      if (!alive) return;
      setState(next);
      if (next.view.state === "connected") { toast("Connected."); router.refresh(); close?.(); return; }
      timer = window.setTimeout(poll, POLL_MS);
    };
    const poll = () => { connectionStateAction("baileys").then(apply).catch(() => { if (alive) timer = window.setTimeout(poll, POLL_MS); }); };
    if (!started.current && shouldInitiate(initial)) { started.current = true; linkedLoginAction().then(apply).catch(() => poll()); }
    else poll();
    return () => { alive = false; if (timer) window.clearTimeout(timer); };
  }, [initial, close, router]);
  const qr = state?.qrDataUrl;
  return (
    <div className="grid min-h-[240px] place-items-center text-center">
      {qr ? <Image key={state?.qrKey ?? "qr"} src={qr} alt="WhatsApp QR" width={220} height={220} unoptimized className="mx-auto" /> : <LoaderCircle aria-label="Waiting for QR" className="size-6 animate-spin text-[#3b6ef5]" />}
      {state?.error ? <p className="mt-2 text-xs text-[#b42318]">{state.error}</p> : null}
    </div>
  );
}

export function ConnectionControl({ provider, view, canConnect, canDisconnect }: { provider: "cloud" | "baileys"; view: ControlView; canConnect: boolean; canDisconnect: boolean }) {
  if (view.state === "connected") {
    return <div className="flex items-center gap-1.5">
      <StatusBadge tone="success">Connected</StatusBadge>
      {provider === "baileys" && view.logout && canDisconnect ? <ActionButton action={linkedLogoutAction} fields={{}} label="Logout" confirmMessage="Log out WhatsApp?" danger /> : null}
    </div>;
  }
  if (provider === "baileys" && view.login && canConnect) {
    return <div className="flex items-center gap-1.5">
      {view.state !== "disconnected" ? <StatusBadge tone={view.tone}>{view.label}</StatusBadge> : null}
      <FormModal trigger="Login" title="WhatsApp login" size="sm"><QrLogin initial={view} /></FormModal>
    </div>;
  }
  return <StatusBadge tone={view.tone}>{view.label}</StatusBadge>;
}
