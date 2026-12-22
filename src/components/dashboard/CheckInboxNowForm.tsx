"use client";

import { checkInboxNowAction } from "@/app/app/inbox-actions";
import OneButtonForm from "./OneButtonForm";

/** "Check inbox now" (the server's copy only): one pass of the inbox and the trackers, then a short count. */
export default function CheckInboxNowForm() {
  return <OneButtonForm action={checkInboxNowAction} label="Check inbox now" busy="Checking" primary />;
}
