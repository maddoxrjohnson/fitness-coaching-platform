"use server";

import { redirect } from "next/navigation";
import { coachAccess, type SignInResult, signIn, signOut } from "@/lib/auth";
import { errorFields } from "@/lib/log/error-fields";

export type SignInState = { status: "idle" } | { status: "error"; message: string };

// The post-sign-in target is fixed, so there is no redirect parameter to abuse.

export async function signInAction(_prev: SignInState, formData: FormData): Promise<SignInState> {
  const access = await coachAccess();
  if (access === "open" || access === "signed-in") redirect("/app");
  if (access !== "needs-sign-in") return { status: "error", message: "Sign-in is not available." };

  const password = String(formData.get("password") ?? "");
  const code = String(formData.get("code") ?? "").replace(/\s/g, "");
  let result: SignInResult;
  // The throttle and the code guard live in the database; an outage shows a message rather than an error page.
  try {
    result = await signIn(password, code);
  } catch (err) {
    console.error("sign-in failed", errorFields(err));
    return { status: "error", message: "Sign-in is unavailable right now. Try again in a minute." };
  }
  if (result === "locked") return { status: "error", message: "Too many attempts. Try again in 15 minutes." };
  if (result === "busy") return { status: "error", message: "Sign-in is busy right now. Try again in a minute." };
  if (result === "invalid") return { status: "error", message: "Incorrect password or code." };
  redirect("/app");
}

export async function signOutAction(): Promise<void> {
  await signOut();
  redirect("/sign-in");
}
