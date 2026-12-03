"use client";

import { useState } from "react";
import { useModalAction } from "@/components/ui/use-modal-action";

import { LoaderCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { ActionState } from "@/lib/actions/types";
import { updateSettingsAction } from "./actions";
import { Switch } from "@/components/ui/toggle";

interface SettingsValues {
  reportFooter: string;
  emailEnabled: boolean;
  smsEnabled: boolean;
  whatsappEnabled: boolean;
  deviceLimitEnabled: boolean;
}

type ToggleName = "emailEnabled" | "smsEnabled" | "whatsappEnabled" | "deviceLimitEnabled";

function toggleSnapshot(values: SettingsValues) {
  return {
    emailEnabled: values.emailEnabled,
    smsEnabled: values.smsEnabled,
    whatsappEnabled: values.whatsappEnabled,
    deviceLimitEnabled: values.deviceLimitEnabled,
  };
}

export function SettingsForm({ values }: { values: SettingsValues }) {
  const [state, action, pending] = useModalAction(updateSettingsAction, {} as ActionState);
  const incoming = toggleSnapshot(values);
  const [source, setSource] = useState(incoming);
  const [toggles, setToggles] = useState(incoming);
  if (
    incoming.emailEnabled !== source.emailEnabled
    || incoming.smsEnabled !== source.smsEnabled
    || incoming.whatsappEnabled !== source.whatsappEnabled
    || incoming.deviceLimitEnabled !== source.deviceLimitEnabled
  ) {
    setSource(incoming);
    setToggles(incoming);
  }

  const setToggle = (name: ToggleName) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setToggles((current) => ({ ...current, [name]: event.target.checked }));
  };

  return (
    <form autoComplete="off" action={action} onReset={(event) => event.preventDefault()} className="space-y-3">
      <section className="rounded-lg border bg-white p-3">
        <h2 className="mb-3 text-sm font-bold">Reports</h2>
        <label className="text-xs font-bold text-[#0d1a2c]">
          Report footer
          <Input name="reportFooter" className="mt-1" defaultValue={values.reportFooter} />
        </label>
      </section>
      <section className="rounded-lg border bg-white p-3">
        <h2 className="mb-3 text-sm font-bold">Provider switches</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          {([
            ["emailEnabled", "Email"],
            ["smsEnabled", "SMS OTP"],
            ["whatsappEnabled", "WhatsApp"],
          ] as const).map(([name, label]) => (
            <div key={name} className="flex items-center justify-between rounded-md border px-3 py-2 text-xs font-semibold">
              <span>{label}</span>
              <Switch name={name} checked={toggles[name]} onChange={setToggle(name)} aria-label={label} />
            </div>
          ))}
        </div>
      </section>
      <section className="rounded-lg border bg-white p-3">
        <h2 className="mb-3 text-sm font-bold">Security</h2>
        <div className="flex items-center justify-between rounded-md border px-3 py-2 text-xs font-semibold">
          <span>Device limit</span>
          <Switch name="deviceLimitEnabled" checked={toggles.deviceLimitEnabled} onChange={setToggle("deviceLimitEnabled")} aria-label="Device limit" />
        </div>
      </section>
      {state.message ? <p className={`text-xs ${state.status === "error" ? "text-[#b42318]" : "text-[#16794b]"}`}>{state.message}</p> : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : null}{pending ? "Saving" : "Save settings"}</Button>
      </div>
    </form>
  );
}
