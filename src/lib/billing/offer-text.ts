/**
 * What a pay link (/checkout/offer) says when it shows no Pay button: the page on load, and the Pay form when its
 * action finds the same, so the two never drift. `gone` never says whether the link was wrong, replaced or out of
 * time. `ask` adds the link to the question form (AskLine), for someone without his WhatsApp.
 */
export const OFFER_TEXT = {
  gone: { heading: "Link expired", text: "This link has expired or been replaced. Message me on WhatsApp for a new one.", ask: true },
  paid: { heading: "Thank you", text: "Your payment is in. Once it has gone through, I'll message you on WhatsApp to get started.", ask: false },
  not_sold: { heading: "Message me", text: "The plan you picked is not one I offer any more. Message me on WhatsApp and we'll sort out your spot.", ask: true },
} as const;

export type OfferTextKey = keyof typeof OFFER_TEXT;
