"use client";

import { signOutEverywhereAction } from "@/app/app/session-actions";
import OneButtonForm from "./OneButtonForm";

/** "Sign out everywhere": ends every session, this one too, and goes to sign-in. */
export function SignOutEverywhereForm() {
  return <OneButtonForm action={signOutEverywhereAction} label="Sign out everywhere" busy="Signing out" />;
}
