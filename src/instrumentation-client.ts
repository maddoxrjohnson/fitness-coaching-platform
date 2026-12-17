import { initBotId } from "botid/client/core";

// Vercel BotID (Basic) for the checkout action, which the checkout form posts to its own page, /checkout (the query
// string is not part of the match), the pay link's action, which a waitlist entry's Pay button posts to /checkout/offer,
// and the question action, which the /ask form posts to /ask. This only wraps fetch
// and XHR: the challenge script loads the first time a matching request is sent, so other pages (and the coach-only
// copy, which has neither) never load it. Vercel serves its path on every deployment by itself (checked on
// all three hosts with no withBotId wrapper: 200 text/javascript), so next.config.ts needs no rewrites. It does nothing
// in `next dev`. Off Vercel (`next build && next start`), or if a browser blocks the script, the action's call fails
// and the form asks for a reload (CheckoutForm's, OfferPayForm's and AskForm's failSoft).
initBotId({
  protect: [
    { path: "/checkout", method: "POST" },
    { path: "/checkout/offer", method: "POST" },
    { path: "/ask", method: "POST" },
  ],
});
