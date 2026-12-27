import type { IntakePayment } from "@/lib/intake/submit";

const muted = "m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]";

/** Why they are on the form, by what has happened to their payment. */
const WHY: Record<IntakePayment, string> = {
  waitlist: "Fill this out so I can get you started as soon as a spot opens.",
  settling: "Thanks for signing up. Your bank payment is on its way and can take a few business days to confirm. Fill this out in the meantime.",
  paid: "Your payment went through. Thanks for signing up. Fill this out so I can get you started as soon as possible.",
};

/**
 * The words above the intake form. Someone who has just paid is told so, and that the page's link is their way back:
 * it is not emailed. The answers are kept in their tab only (draft.ts), so the link alone does not bring them back.
 */
export default function IntakeIntro({ payment, lastDay }: { payment: IntakePayment | null; lastDay: string | null }) {
  return (
    <>
      {payment === "waitlist" ? <p className={muted}>My spots are full, so this puts you on the waitlist. No payment was taken.</p> : null}
      {payment ? <p className={muted}>{WHY[payment]}</p> : null}
      {payment && payment !== "waitlist" && lastDay ? (
        <p className="m-0">
          <b>Can&apos;t finish now?</b> Save this page&apos;s link. It brings you back to this form and stops working on {lastDay}. What you fill in stays only in this tab until you send it.
        </p>
      ) : null}
    </>
  );
}
