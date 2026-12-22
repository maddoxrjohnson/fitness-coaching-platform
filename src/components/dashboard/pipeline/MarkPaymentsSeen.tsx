"use client";

import { useEffect } from "react";
import { markPaymentsSeenAction } from "@/app/app/pipeline-actions";

/**
 * Renders nothing. Once the Pipeline page is on screen, marks the payments it showed as seen, which clears the "new
 * payments" notice. Done after render rather than during it, so the notice in the layout is refreshed too. A failed
 * call only leaves the notice up.
 */
export default function MarkPaymentsSeen({ recordedUpTo }: { recordedUpTo: string }) {
  useEffect(() => {
    markPaymentsSeenAction(recordedUpTo).catch(() => {});
  }, [recordedUpTo]);
  return null;
}
