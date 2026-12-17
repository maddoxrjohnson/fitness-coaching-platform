import Link from "next/link";
import type { CSSProperties } from "react";
import { formatPrice, upfrontSummary } from "@/lib/site/pricing";
import { getPublicPricing } from "@/lib/site/public-pricing";
import { upfrontLengths } from "@/lib/billing/checkout";
import Arrow from "./Arrow";
import Reveal from "./Reveal";
import Tick from "./Tick";
import Words from "./Words";

/** What both plans include, as the section already says it. */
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
  const up = upfrontSummary(pricing);
  const [short, long] = upfrontLengths(pricing);
  const plans = [
    {
      name: "Month to month",
      price: formatPrice(pricing.monthly.perMonth, pricing.currency),
      note: "Billed monthly.",
      flag: null,
      buttons: [{ label: full ? "Join the waitlist" : "Start monthly", aria: undefined, href: "/checkout?plan=monthly&months=1", cls: "btn btn-p" }],
    },
    {
      name: `${pricing.upfront.minMonths} months or more`,
      price: formatPrice(pricing.upfront.perMonth, pricing.currency),
      note: `Paid upfront, from ${formatPrice(up.total, pricing.currency)} for ${pricing.upfront.minMonths} months.`,
      flag: up.saved > 0 ? "Best value" : null,
      // The shorter length is in the paper's primary (near-black), the longer one in its secondary (felt green).
      // When full both say "Join the waitlist", so a screen reader also hears which length each is for.
      buttons: [short, long].map((m, i) => ({
        label: full ? "Join the waitlist" : `Pay ${m} months`,
        aria: full ? `Join the waitlist, ${m} months` : undefined,
        href: `/checkout?plan=upfront&months=${m}`,
        cls: i === 0 ? "btn btn-p" : "btn btn-s",
      })),
    },
  ];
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
            <div key={p.name} className="rc surface-paper" data-r style={{ "--s": i } as CSSProperties}>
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
              <div className="btns">
                {p.buttons.map((b) => (
                  <Link key={b.href} className={b.cls} href={b.href} aria-label={b.aria}>
                    {b.label}
                    <Arrow />
                  </Link>
                ))}
              </div>
              <p className="rc-ft">Every plan built and adjusted by me</p>
            </div>
          ))}
        </div>
        <p className="sr-only" id="included-heading">
          Both plans include
        </p>
        <ul className="incl" role="list" aria-labelledby="included-heading">
          {INCLUDED.map((item) => (
            <li key={item}>
              <Tick />
              {item}
            </li>
          ))}
        </ul>
      </Reveal>
    </section>
  );
}
