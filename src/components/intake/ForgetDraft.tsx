"use client";

import { useEffect } from "react";
import { forgetKept } from "@/components/form/keep-typed";

/**
 * On the page of a link that takes no form any more: removes the answers this tab still kept for it. The form removes
 * them itself when it is sent; this covers a send that arrived while its answer was lost, and a link that closed. The
 * intake page also uses it for what the payment form kept.
 */
export default function ForgetDraft({ draftKey }: { draftKey: string }) {
  useEffect(() => forgetKept(draftKey), [draftKey]);
  return null;
}
