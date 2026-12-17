"use client";

import { useActionState } from "react";
import type { SignInState } from "@/app/sign-in/actions";

export default function SignInForm({
  action,
}: {
  action: (prev: SignInState, formData: FormData) => Promise<SignInState>;
}) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" } as SignInState);

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <label className="flex flex-col gap-1">
        <span className="text-[length:var(--text-body-sm)] font-medium">Password</span>
        <input className="apply-input" type="password" name="password" autoComplete="current-password" required />
      </label>
      <label className="flex flex-col gap-1">
        <span className="text-[length:var(--text-body-sm)] font-medium">6-digit code from your authenticator app</span>
        <input
          className="apply-input"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
        />
      </label>
      <div className="flex flex-wrap items-center gap-4">
        <button type="submit" className="pill pill-primary" disabled={pending}>
          {pending ? "Signing in" : "Sign in"}
        </button>
        {state.status === "error" ? (
          <span className="apply-err" role="alert">
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
