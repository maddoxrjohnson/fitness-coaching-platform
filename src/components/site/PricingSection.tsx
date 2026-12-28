import Link from "next/link";
import type { CSSProperties } from "react";
import { TERMS, formatPrice, monthsLabel, termSaving, termTotal } from "@/lib/site/pricing";
import { getPublicPricing } from "@/lib/site/public-pricing";
import Arrow from "./Arrow";
import Reveal from "./Reveal";
import Tick from "./Tick";
import Words from "./Words";

/** What every plan includes, listed under the prices so that See plans lands on a whole receipt, even on a short phone. */
const INCLUDED = [
  "Custom training program",
  "Custom meal plan",
  "Cardio and step targets",
  "Form checks",
  "Supplementation guidance",
  "Weekly check-ins",
  "Plan changes by hand",
  "Direct line on WhatsApp",
];

/** What happens once a plan is paid for, in order. */
const AFTER = [
  { what: "You fill in a form", how: "Your goals, food, schedule and health, with a health waiver to sign. You pick your check-in day here too." },
  { what: "I message you on WhatsApp", how: "As soon as I can." },
  { what: "I write your plan", how: "Training and meals, done before your first check-in." },
  { what: "You check in every week", how: "On the day you picked. I read it and update your plan by hand." },
];

/** Each term's button colour. */
const BUTTON = { 1: "btn-p", 3: "btn-s", 6: "btn-red" } as const;

/**
 * The public prices are the coach's saved ones; if the database cannot be read, the built-in prices still show. They
 * come from a cache that refreshes in the background (getPublicPricing: a change can take a visit or two to show), so the
 * section is in the prerendered page. It does not look at whether the spots are full: the checkout's action does.
 */
export default async function PricingSection() {
  const pricing = await getPublicPricing();
  const plans = TERMS.map((term) => ({
    term,
    name: monthsLabel(term),
    price: formatPrice(pricing.perMonth[term], pricing.currency),
    // True whether the plan renews or is paid once.
    note: term === 1 ? "Billed one month at a time." : `Billed as ${formatPrice(termTotal(pricing, term), pricing.currency)} for ${term} months.`,
    saving: termSaving(pricing, term),
    flag: term === 6 && pricing.perMonth[6] < pricing.perMonth[1] ? "Best value" : null,
    href: `/checkout?months=${term}`,
  }));
  return (
    <section className="surface-felt price4" id="pricing">
      <Reveal className="wrap">
        <h2 className="display display-section split">
          <Words text="Pricing" />
        </h2>
        {/* Paper receipts on the felt: real prices, printed (they never count or roll). */}
        <div className="rcpts">
          {plans.map((p, i) => (
            <div key={p.term} className="rc surface-paper" data-r style={{ "--s": i } as CSSProperties}>
              <div className="rc-h">
                <h3>{p.name}</h3>
                {/* The accent red is for text on black: the flag is a small black object on the paper. */}
                {p.flag ? <span className="flag surface-panel">{p.flag}</span> : null}
              </div>
              <p className="display display-price pr-n">
                <span className="pr-num">{p.price}</span>
                <span className="price-per"> / month</span>
              </p>
              <p className="note">
                {p.note}
                {p.saving > 0 ? <b className="save"> You save {formatPrice(p.saving, pricing.currency)}.</b> : null}
              </p>
              {/* Near-black, felt green, and red for the longest term. */}
              <div className="btns">
                <Link className={`btn ${BUTTON[p.term]}`} href={p.href}>
                  {`Choose ${p.name}`}
                  <Arrow />
                </Link>
              </div>
            </div>
          ))}
        </div>
        <div className="gets">
          <h3 className="gets-h" id="included-heading">
            Every plan includes
          </h3>
          <ul className="incl" role="list" aria-labelledby="included-heading">
            {INCLUDED.map((item) => (
              <li key={item}>
                <Tick />
                {item}
              </li>
            ))}
          </ul>
        </div>
        <div className="price-call">
          <p>
            <b>Not sure yet?</b> Talk to me first. It&apos;s free.
          </p>
          <Link className="btn" href="/ask?call=1">
            Request a 15-minute call
          </Link>
        </div>
        {/* As /terms says it. */}
        <p className="price-cancel">
          Renew automatically or pay once. Each term is paid up front. Stop renewing anytime, and your coaching runs to the end of the term you&apos;ve paid for.
        </p>
        <div className="after">
          <h3 className="display display-step">After you pay</h3>
          <ol role="list">
            {AFTER.map((s) => (
              <li key={s.what}>
                <b>{s.what}</b>
                <span>{s.how}</span>
              </li>
            ))}
          </ol>
          <p className="promise">
            <Tick />
            Full refund if I can&apos;t take you on.
          </p>
        </div>
      </Reveal>
    </section>
  );
}
