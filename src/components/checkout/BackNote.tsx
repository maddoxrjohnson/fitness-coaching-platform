"use client";

import { useLayoutEffect, useState } from "react";
import { readDetails } from "./kept-details";

// Whether this page load has looked already. A page the browser froze and showed again on Back is mounted anew by Next, and
// for a moment still sees the tab's storage as it was before the payment (Chrome), so it must not look a second time.
let looked = false;

/**
 * For someone back from Stripe's page without paying (its cancel link, sessionParams). The address alone proves nothing:
 * a payer can come back to it too, and must never read that nothing was charged. So it shows only while this tab still
 * keeps their details, which the intake page removes after a payment. It must come before CheckoutForm on the page:
 * layout effects run in page order, and the form's takes the kept details as it reads them.
 */
export default function BackNote() {
  const [kept, setKept] = useState(false);
  useLayoutEffect(() => {
    if (looked) return;
    looked = true;
    // Known only in the browser; a first render with it would not match the server's.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (Object.keys(readDetails()).length) setKept(true);
  }, []);
  if (!kept) return null;
  return (
    <p role="status" className="m-0 rounded-[var(--radius-control)] border border-[var(--color-brand-green)] px-3.5 py-3 text-[length:var(--text-body-sm)]">
      Nothing was charged. Your details are still here.
    </p>
  );
}
