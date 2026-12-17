"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const EVERY_MS = 3000;
/** About a minute of tries. */
const TRIES = 20;

/**
 * While Stripe's payment event has not reached the site, reloads the page's data every 3 seconds; the page shows the
 * form once the checkout moves on. After about a minute it stops and says so, in the same status line, so a screen
 * reader announces the change.
 */
export default function PaymentWait({ className }: { className?: string }) {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  const waiting = tries < TRIES;

  useEffect(() => {
    if (!waiting) return;
    const t = setTimeout(() => {
      setTries((n) => n + 1);
      router.refresh();
    }, EVERY_MS);
    return () => clearTimeout(t);
  }, [tries, waiting, router]);

  return (
    <p role="status" className={className}>
      {waiting ? "Confirming your payment…" : "This is taking longer than usual. Keep this link and come back to it."}
    </p>
  );
}
