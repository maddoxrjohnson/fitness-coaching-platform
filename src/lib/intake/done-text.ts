import type { IntakeLinkState } from "./submit";

type Done = { heading: string; text: string; portal: boolean; ask?: true };

/**
 * What /intake says when it shows no form: the page (src/app/intake/page.tsx) on load, and the form when a send succeeds
 * (as `submitted`, or `waitlisted` for a waitlist entry) or finds the link closed, so the two never drift. `portal`: show the renewing plan's portal line.
 * `ask`: show the link to the question form (AskLine), for someone without his WhatsApp.
 * The page shows its own waiting line for `confirming` (PaymentWait); the form, which cannot wait, shows this text.
 */
export const INTAKE_DONE: Record<Exclude<IntakeLinkState, "form">, Done> = {
  submitted: {
    heading: "Received, thank you",
    text: "I'll read your answers and message you on WhatsApp to get started. A bank payment can take a few business days to confirm.",
    portal: true,
  },
  waitlisted: {
    heading: "You're on the waitlist",
    text: "My spots are full right now, but you're in the queue. I'll reach out as soon as a spot opens. Nothing has been charged.",
    portal: false,
  },
  repeat: { heading: "Thank you", text: "You're all set, no form needed. I'll message you on WhatsApp.", portal: true },
  invalid: { heading: "Link not valid", text: "This link is not valid or has expired. Message me on WhatsApp for a new one.", portal: false, ask: true },
  expired: { heading: "Link expired", text: "This link has expired. Message me on WhatsApp for a new one.", portal: false, ask: true },
  confirming: { heading: "Thank you", text: "Your payment is still being confirmed. Reload this page in a minute.", portal: false },
};
