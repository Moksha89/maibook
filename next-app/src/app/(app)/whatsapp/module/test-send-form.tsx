"use client";

import { useState } from "react";
import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FormFooter } from "@/components/ui/form-footer";
import { FormModal } from "@/components/ui/form-modal";
import { Input, Select, Textarea } from "@/components/ui/input";
import { SegmentedToggle } from "@/components/ui/toggle";
import { useModalAction } from "@/components/ui/use-modal-action";
import type { ActionState } from "@/lib/actions/types";
import { sendTestAction } from "./actions";

function Body({ recipients, templates }: { recipients: { value: string; label: string }[]; templates: { name: string; params: number }[] }) {
  const [state, action, pending] = useModalAction(sendTestAction, {} as ActionState);
  const [mode, setMode] = useState("TEXT");
  return <form autoComplete="off" action={action} className="grid gap-2 text-xs">
    <Select name="recipient" required defaultValue=""><option value="" disabled>Own number</option>{recipients.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</Select>
    <SegmentedToggle name="mode" label="Type" size="xs" className="w-fit" value={mode} onChange={setMode} submitOnChange={false} options={[{ value: "TEXT", label: "Text" }, { value: "TEMPLATE", label: "Template" }]} />
    {mode === "TEXT" ? <Textarea name="body" rows={2} required maxLength={1000} placeholder="Message" /> : <>
      <Select name="template" required defaultValue="maibook_test">{templates.map((item) => <option key={item.name} value={item.name}>{item.name}{item.params ? ` (${item.params})` : ""}</option>)}</Select>
      <Input name="params" placeholder="a | b | c" autoComplete="off" />
    </>}
    {state.status === "error" && state.message ? <p className="text-xs text-[#b42318]">{state.message}</p> : null}
    <FormFooter><Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}Send test</Button></FormFooter>
  </form>;
}

export function TestSendForm(props: Parameters<typeof Body>[0]) {
  return <FormModal trigger="Send test" title="Send test" size="sm"><Body {...props} /></FormModal>;
}
