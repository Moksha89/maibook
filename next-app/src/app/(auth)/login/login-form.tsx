"use client";

import { useActionState } from "react";
import { LoaderCircle, LockKeyhole } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { loginAction, type LoginState } from "./actions";

const initialState: LoginState = {};

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, initialState);
  
  if (state.challengeId) return <form autoComplete="off" action={action} className="space-y-3" noValidate><input type="hidden" name="mode" value="otp" /><input type="hidden" name="challengeId" value={state.challengeId} /><div><label htmlFor="code" className="mb-1 block text-xs font-bold text-[#0d1a2c]">Verification code{state.maskedPhone ? ` sent to ${state.maskedPhone}` : ""}</label><Input id="code" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} autoFocus /></div>{state.message ? <p className="text-xs text-[#3b4d63]">{state.message}</p> : null}{state.error ? <div role="alert" className="rounded-md border border-[#efb6b0] bg-[#fff1ef] px-3 py-2 text-xs text-[#9e2017]">{state.error}</div> : null}<Button type="submit" className="w-full" disabled={pending}>{pending ? <LoaderCircle className="size-4 animate-spin" /> : <LockKeyhole className="size-4" />}{pending ? "Verifying" : "Verify and sign in"}</Button></form>;

  return (
    <form autoComplete="off" action={action} className="space-y-3" noValidate>
      <div>
        <label htmlFor="identifier" className="mb-1 block text-xs font-bold text-[#0d1a2c]">Username, email, or phone</label>
        <Input id="identifier" name="identifier" autoComplete="noautofill" autoFocus aria-invalid={Boolean(state.fieldErrors?.identifier)} />
        {state.fieldErrors?.identifier ? <p className="mt-1 text-xs text-[#b42318]">{state.fieldErrors.identifier[0]}</p> : null}
      </div>
      <div>
        <label htmlFor="password" className="mb-1 block text-xs font-bold text-[#0d1a2c]">Password</label>
        <Input id="password" name="password" type="password" autoComplete="new-password" strength={false} aria-invalid={Boolean(state.fieldErrors?.password)} />
        {state.fieldErrors?.password ? <p className="mt-1 text-xs text-[#b42318]">{state.fieldErrors.password[0]}</p> : null}
      </div>
      {state.error ? <div role="alert" className="rounded-md border border-[#efb6b0] bg-[#fff1ef] px-3 py-2 text-xs text-[#9e2017]">{state.error}</div> : null}
      <Button type="submit" className="w-full" disabled={pending}>
        {pending ? <LoaderCircle className="size-4 animate-spin" /> : <LockKeyhole className="size-4" />}
        {pending ? "Signing in" : "Sign in"}
      </Button>
    </form>
  );
}
