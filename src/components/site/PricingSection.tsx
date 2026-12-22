import Link from "next/link";
import type { CSSProperties } from "react";
import { TERMS, formatPrice, monthsLabel, termTotal } from "@/lib/site/pricing";
import { getPublicPricing } from "@/lib/site/public-pricing";
import Arrow from "./Arrow";
import Reveal from "./Reveal";
import Tick from "./Tick";
import Words from "./Words";

/** What every plan includes, as the section already says it. */
const INCLUDED = [
  "Weekly check-ins",
  "Hand-made plan changes",
  "Direct line on WhatsApp",
  "Full refund if I can't take you on",
];

/**
 * The public prices are the coach's saved ones; if the database cannot be read, the built-in prices still show. While
 * the spots are full (site_capacity) the buttons join the waitlist, through the same checkout links; if that cannot be
 * read the section shows the normal view, as checkout checks again on the server. Both come from a cache that refreshes
 * in the background (getPublicPricing: a change can take a visit or two to show), so the section is in the prerendered
 * page.
 */
export default async function PricingSection() {
  const { pricing, full } = await getPublicPricing();
  const plans = TERMS.map((term) => ({
    term,
    name: monthsLabel(term),
    price: formatPrice(pricing.perMonth[term], pricing.currency),
    // True whether the plan renews or is paid once.
    note: term === 1 ? "Billed one month at a time." : `Billed as ${formatPrice(termTotal(pricing, term), pricing.currency)} for ${term} months.`,
    flag: term === 6 && pricing.perMonth[6] < pricing.perMonth[1] ? "Best value" : null,
    href: `/checkout?months=${term}`,
  }));
  return (
    <section className="surface-felt price4" id="pricing">
      <Reveal className="wrap">
        <h2 className="display display-section split">
          <Words text="Pricing" />
        </h2>
        {full ? (
          <p className="price-full">
            My spots are full right now. Apply anyway and you&apos;ll join the waitlist. No payment until a spot opens.
          </p>
        ) : null}
        {/* Paper receipts on the felt: real prices, printed (they never count or roll). */}
        <div className="rcpts">
          {plans.map((p, i) => (
            <div key={p.term} className="rc surface-paper" data-r style={{ "--s": i } as CSSProperties}>
              <div className="rc-h">
                <h3>{p.name}</h3>
                {/* Red goes on black only: the flag is a small black object on the paper. */}
                {p.flag ? <span className="flag surface-panel">{p.flag}</span> : null}
              </div>
              <p className="display display-price pr-n">
                <span className="pr-num">{p.price}</span>
                <span className="price-per"> / month</span>
              </p>
              <p className="note">{p.note}</p>
              {/* Near-black, and felt green for the longest term. While full all three say "Join the waitlist", so a
                  screen reader also hears which term each is for. */}
              <div className="btns">
                <Link className={p.term === 6 ? "btn btn-s" : "btn btn-p"} href={p.href} aria-label={full ? `Join the waitlist, ${p.name}` : undefined}>
                  {full ? "Join the waitlist" : `Choose ${p.name}`}
                  <Arrow />
                </Link>
              </div>
              <p className="rc-ft">Every plan built and adjusted by me</p>
            </div>
          ))}
        </div>
        {/* As /terms says it. */}
        <p className="price-cancel">
          Renew automatically or pay once: you choose at checkout. Cancel anytime. You won&apos;t be charged again, and your coaching runs to the end of the term you&apos;ve paid for.
        </p>
        <p className="sr-only" id="included-heading">
          Every plan includes
        </p>
        <ul className="incl" role="list" aria-labelledby="included-heading">
          {INCLUDED.map((item) => (
            <li key={item}>
              <Tick />
              {item}
            </li>
          ))}
        </ul>
        {/* Kept while the spots are full too: a call can still lead to the waitlist. */}
        <p className="price-call">
          Not sure yet?{" "}
          <Link className="text-link" href="/ask?call=1">
            Request a free <span className="whitespace-nowrap">15-minute call.</span>
          </Link>
        </p>
      </Reveal>
    </section>
  );
}
