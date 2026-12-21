import type { Metadata } from "next";
import Image from "next/image";
import type { ReactNode } from "react";
import Arrow from "@/components/site/Arrow";
import HeldStory from "@/components/site/HeldStory";
import HidingHeader from "@/components/site/HidingHeader";
import { COUNT_STATE, STRIP_LABELS } from "@/components/site/motion";
import PricingSection from "@/components/site/PricingSection";
import Reveal from "@/components/site/Reveal";
import { FooterLinks } from "@/components/site/SiteFooter";
import SmoothScroll from "@/components/site/SmoothScroll";
import StableViewport from "@/components/site/StableViewport";
import TapeStrip from "@/components/site/TapeStrip";
import Tick from "@/components/site/Tick";
import Words from "@/components/site/Words";
import { type ExampleTicket, type ExampleTotals, exampleTicket } from "@/lib/site/example-ticket";
import { SITE_OPEN_GRAPH } from "@/lib/site/open-graph";

// Title and description are the layout's. Shared links arrive with the platforms' own query parameters, so the one address
// is named for search engines and link previews. A page's openGraph replaces the layout's whole, so it is repeated here.
export const metadata: Metadata = { alternates: { canonical: "/" }, openGraph: { ...SITE_OPEN_GRAPH, url: "/" } };

/** The method's four steps: a big word, its headline and one line (brand guide, Public site). Each carries its own slip. */
const CHAPTERS = [
  {
    word: "Sign up",
    title: "You sign up",
    body: "Pick a plan and pay, then tell me about your goals, schedule, preferences, and experience on a short form.",
  },
  {
    word: "Nutrition",
    title: "No cookie-cutter BS.",
    body: "I create a meal plan based on your dietary preferences and metabolic needs. Adjustments are made based on your body's response.",
  },
  {
    word: "Training",
    title: "No second-guessing.",
    body: "Your split, exercises, weekly volume, steps and cardio, written for your goal, your schedule, and what you can recover from.",
  },
  {
    word: "Adjust",
    title: "Weekly updates.",
    body: "You check in with photos and a short update. I read it, decide what changes, and write the changes into your plan. Every change is logged with the old value and the new value.",
  },
];

/** The Sign up slip: the intake form's answers. */
const INTAKE = [
  ["Goal", "Contest prep"],
  ["Training", "5 days a week"],
  ["Schedule", "Lifts at 6 am"],
  ["Check-in day", "Monday"],
  ["Dietary restrictions", "Celiac"],
] as const;

/** The Training slip: what the training plan sets. */
const TRAINING = [
  ["Split", "Upper, lower, push, pull, legs"],
  ["Exercises", "For your weak points"],
  ["Weekly sets", "12 to 16 a muscle"],
  ["Steps", "10,000 a day"],
  ["Cardio", "5 × 25 min, fasted or post-training"],
] as const;

const FACTS = ["Weekly check-ins", "Plans adjusted by hand", "Direct line on WhatsApp"];

/** The coach's bio, in his own words. */
const BIO =
  "My name is Maddox, and I've been on my own physique journey for over 5 years. I've competed in bodybuilding since I was 17, earned my natural pro card at 19, and worked as a personal trainer and a nutrition educator. Through the years, my progress has been accelerated by the guidance I've received from peers, competitors, and coaches. I aim to give you that same guidance, so you can reach your fitness goals as efficiently and sustainably as possible.";

/** The FAQ, the coach's own answers, in his order. */
const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: "Who do you coach?",
    a: "Whether you're aiming to step on stage for the first time or just want to look good at the beach, I can help. I coach both competitors and non-competitors. I don't give PED guidance or advice.",
  },
  {
    q: "Is my plan unique to me?",
    a: "Yes. Your training and nutrition plans are fully customized to your goals, needs, and preferences. I write every plan myself (no AI-generated plans) and update it as often as weekly, based on how your body responds.",
  },
  {
    q: "How do check-ins work?",
    a: (
      <>
        <p>
          You check in once a week, on a day you choose. That morning, weigh yourself fasted, take your progress photos, and
          fill out a short questionnaire, then send all three to me on WhatsApp. Example check-in photos:
        </p>
        <div className="faq-photos">
          <CheckinPhotos sizes="120px" className="cph" />
        </div>
      </>
    ),
  },
  {
    q: "What if you can't take me on?",
    a: "Every client gets the attention they need, so I keep a hard limit on how many I coach at once. If my spots are full when you apply, I'll let you know and add you to the waitlist, and I'll reach out as soon as a spot opens. If I review your application and don't think my coaching is the best fit for you, I'll tell you and refund you in full if you've already paid.",
  },
  {
    q: "How do I reach you?",
    a: (
      <>
        <p>To start, pick a plan.</p>
        <a className="btn" href="#pricing">
          See pricing
        </a>
        <p>Still have a question? Ask me directly.</p>
        <a className="btn" href="/ask">
          Ask a question
        </a>
      </>
    ),
  },
];

/** The two example check-in photos, in the FAQ and on the Adjust slip. */
function CheckinPhotos({ sizes, className }: { sizes: string; className: string }) {
  return (
    <>
      <Image src="/about/checkin-back.jpg" alt="Example check-in photo, back pose" width={900} height={1200} sizes={sizes} className={className} />
      <Image src="/about/checkin-side.jpg" alt="Example check-in photo, side pose" width={900} height={1200} sizes={sizes} className={className} />
    </>
  );
}

/** A paper slip's header row: what it is, and the Example mark (every slip is an example; the receipts are not). */
function SlipHead({ children }: { children: ReactNode }) {
  return (
    <div className="o-h">
      <span>{children}</span>
      <span className="ex">Example</span>
    </div>
  );
}

/**
 * The totals strip at a slip's foot, in Exo 2. Its digits may count (motion), so screen readers get a copy of the
 * final numbers instead.
 */
function Strip({ label, totals, off }: { label: string; totals: ExampleTotals; off?: boolean }) {
  return (
    <div className={off ? "o-st off" : "o-st"}>
      <p className="o-sl">{label}</p>
      <p className="o-sv" aria-hidden="true">
        <span>
          <b>{totals.protein}</b>
          <small>g protein</small>
        </span>
        <span>
          <b>{totals.carbs}</b>
          <small>g carbs</small>
        </span>
        <span>
          <b>{totals.fat}</b>
          <small>g fat</small>
        </span>
        <span>
          <b>{totals.calories}</b>
          <small>kcal</small>
        </span>
      </p>
      <p className="sr-only">
        {totals.protein} g protein, {totals.carbs} g carbs, {totals.fat} g fat, {totals.calories} kcal
      </p>
    </div>
  );
}

/** The meal's foods and grams; with `macros`, each food's protein, carbs and fat under its name. */
function MealRows({ t, macros, caption }: { t: ExampleTicket; macros?: boolean; caption?: string }) {
  return (
    <table className="o-rows">
      {caption ? <caption className="o-cap">{caption}</caption> : null}
      <thead className="sr-only">
        <tr>
          <th scope="col">Food</th>
          <th scope="col">Amount</th>
        </tr>
      </thead>
      <tbody>
        {t.rows.map((r) => (
          <tr key={r.food}>
            <th scope="row">
              {r.food}
              {macros ? (
                <>
                  <span className="pcf" aria-hidden="true">
                    P <b>{r.protein}</b> · C <b>{r.carbs}</b> · F <b>{r.fat}</b>
                  </span>
                  <span className="sr-only">
                    : {r.protein} g protein, {r.carbs} g carbs, {r.fat} g fat
                  </span>
                </>
              ) : null}
            </th>
            <td>{r.grams} g</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** A slip's list of answers or settings, a term and its value on each line. */
function SlipList({ items }: { items: readonly (readonly [string, string])[] }) {
  return (
    <dl className="o-dl">
      {items.map(([term, value]) => (
        <div key={term}>
          <dt>{term}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The Nutrition slip's "Day targets" line, in the P · C · F shorthand, with a spoken copy. */
function DayTargets({ t }: { t: ExampleTicket }) {
  const g = t.targets;
  return (
    <p className="o-tg">
      <span>Day targets</span>
      <b aria-hidden="true">
        {g.protein} P · {g.carbs} C · {g.fat} F · {g.calories} kcal
      </b>
      <span className="sr-only">
        : {g.protein} g protein, {g.carbs} g carbs, {g.fat} g fat, {g.calories} kcal
      </span>
    </p>
  );
}

/**
 * The method's paper slips, one per step: the intake form, the nutrition (the day's targets and a meal computed from
 * a tiny food bank with the app's own maths, src/lib/site/example-ticket.ts), the training and the check-in with its
 * changes. This is a slip's content above its totals strip, and its accessible name.
 */
function slipLayer(chapter: number, t: ExampleTicket): { label: string; body: ReactNode } {
  if (chapter === 0) {
    return {
      label: "Example intake form",
      body: (
        <>
          <SlipHead>Intake form</SlipHead>
          <SlipList items={INTAKE} />
        </>
      ),
    };
  }
  if (chapter === 1) {
    return {
      label: "Example nutrition plan, training day",
      body: (
        <>
          <SlipHead>Nutrition, training day</SlipHead>
          <DayTargets t={t} />
          <MealRows t={t} macros caption="Meal 2" />
        </>
      ),
    };
  }
  if (chapter === 2) {
    return {
      label: "Example training plan",
      body: (
        <>
          <SlipHead>Training</SlipHead>
          <SlipList items={TRAINING} />
        </>
      ),
    };
  }
  return {
    label: "Example check-in: week 6",
    body: (
      <>
        <SlipHead>Check-in, week 6</SlipHead>
        <div className="o-pr">
          <CheckinPhotos sizes="150px" className="pr" />
        </div>
        {t.change.map((c) => (
          <p key={c.label} className="chg">
            <span>Meal 2, {c.label}</span>
            <span className="ch">
              <del>
                <span className="sr-only">was </span>
                {c.from} g
              </del>{" "}
              <span aria-hidden="true">→</span>{" "}
              <ins>
                <span className="sr-only">now </span>
                {c.to} g
              </ins>
            </span>
          </p>
        ))}
      </>
    ),
  };
}

/** Each step's totals strip: the meal on Nutrition, the meal after the changes on Adjust, none on the other two. */
function SlipStrip({ chapter, t }: { chapter: number; t: ExampleTicket }) {
  const label = STRIP_LABELS[chapter];
  const totals = [null, t.totals, null, t.after][chapter];
  return label && totals ? <Strip label={label} totals={totals} /> : null;
}

const STAMP = (
  <p className="stamp surface-panel" aria-hidden="true">
    Calculated to the gram
  </p>
);

/** A chapter's own slip on its felt spot. */
function Slip({ chapter, t }: { chapter: number; t: ExampleTicket }) {
  const { label, body } = slipLayer(chapter, t);
  return (
    <figure className="obj-s" aria-label={label}>
      <span className="obj-spot surface-felt" aria-hidden="true" />
      <div className="pap surface-paper">
        {body}
        <SlipStrip chapter={chapter} t={t} />
        {chapter === COUNT_STATE ? STAMP : null}
      </div>
    </figure>
  );
}

/**
 * The one slip the held method shows (large screens with motion): the four slips as layers over one totals strip that
 * moves between their numbers. Hidden unless held, and always from screen readers, since each chapter keeps its own.
 * It is served on Sign up, so the held layout is whole before any script. Sign up has no strip, so the strip is there
 * but off, holding Nutrition's label and final numbers for the motion to move from; the stamp shows only on Nutrition.
 */
function HeldSlip({ t }: { t: ExampleTicket }) {
  return (
    <figure className="obj counted" data-s="0" aria-hidden="true">
      <span className="spot surface-felt" />
      <div className="pap pap-pin surface-paper">
        {CHAPTERS.map((c, i) => (
          <div key={c.word} className={i === 0 ? "pl on" : "pl"}>
            {slipLayer(i, t).body}
          </div>
        ))}
        <Strip label={STRIP_LABELS[COUNT_STATE]} totals={t.totals} off />
        {STAMP}
      </div>
    </figure>
  );
}

/** What the tape lists, in the coach's order and capitals. Shown nowhere else on the page. */
const TAPE = [
  "Training Programs",
  "Meal Plans",
  "Cardio Targets",
  "Step Counts",
  "Form Checks",
  "Supplementation Guidance",
  "Tailored To Your Needs",
];

/**
 * The tape under the first screen: what the coaching covers, between green dots. The moving strip is hidden from
 * screen readers (it repeats itself and moves, with a button to stop it), so a visually hidden list after it gives
 * them the same items once.
 */
function Tape() {
  // Two copies, so the strip can loop once it moves.
  const half = (
    <div className="mq-s">
      {TAPE.map((item) => (
        <span key={item} className="mq-c">
          <span className="mq-i">{item}</span>
          <span className="mq-dot" />
        </span>
      ))}
    </div>
  );
  return (
    <div className="wrap">
      <TapeStrip>
        <div className="mq-t">
          {half}
          {half}
        </div>
      </TapeStrip>
      {/* role="list": Safari drops the list role when list-style is none (Tailwind's preflight). */}
      <ul className="sr-only" role="list">
        {TAPE.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </div>
  );
}

export default function Home() {
  const t = exampleTicket();
  return (
    <div className="home surface-panel">
      <SmoothScroll />
      <StableViewport />
      <HidingHeader>
        <div className="wrap hd-in">
          <a href="#top" aria-label="777 Training and Nutrition, top of page">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </a>
          <nav className="hd-nav" aria-label="Main">
            <a className="btn btn-p" href="#pricing">
              Apply
              <Arrow />
            </a>
            <a className="nl" href="#how-it-works">
              How it works
            </a>
            <a className="nl" href="#about">
              About
            </a>
            <a className="nl" href="#pricing">
              Pricing
            </a>
          </nav>
        </div>
      </HidingHeader>

      <main>
        <section className="hero" id="top">
          <div className="wrap">
            <div className="g">
              <div className="c s12 cin hero-cin">
                <Image
                  src="/about/training.jpg"
                  alt="Maddox in a front double-biceps pose"
                  width={1206}
                  height={2113}
                  sizes="(max-width: 900px) 100vw, (max-width: 1320px) 58vw, 760px"
                  quality={90}
                  loading="eager"
                  fetchPriority="high"
                  className="cimg"
                />
                <p className="lbl">
                  <span>
                    Maddox Johnson, <span className="whitespace-nowrap">Natural Pro Bodybuilder</span>
                  </span>
                </p>
                <div className="cin-in">
                  <h1 className="display display-hero">
                    <Words text="Hit your goals." />
                  </h1>
                </div>
              </div>
              <div className="c s12 hero-go">
                <p className="cred">Every program is tailored to your needs.</p>
                <div className="ctas">
                  <a className="btn btn-p" href="#pricing">
                    See plans
                    <Arrow />
                  </a>
                  <a className="btn" href="#how-it-works">
                    How it works
                  </a>
                </div>
              </div>
              <ul className="contents" role="list">
                {FACTS.map((f) => (
                  <li key={f} className="c s4 fact">
                    <Tick />
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        <Tape />

        <HeldStory values={t.values}>
          <div className="pin">
            <div className="wrap lay8 st-g">
              <div className="st-l">
                {/* Phones, while held: the step names in a row (the big words and the label are hidden there). */}
                <ol className="bw-row" aria-hidden="true">
                  {CHAPTERS.map((c, i) => (
                    <li key={c.word} className={i === 0 ? "on" : undefined}>
                      {c.word}
                    </li>
                  ))}
                </ol>
                <h2 className="eyebrow">The process</h2>
                <div className="bw-box">
                  <svg className="bw-ar" viewBox="0 0 44 24" width="44" height="24" aria-hidden="true">
                    <path d="M0 12h40M30 2l10 10-10 10" fill="none" stroke="currentColor" strokeWidth="3" />
                  </svg>
                  <ol className="bw" role="list">
                    {CHAPTERS.map((c, i) => (
                      <li key={c.word} className={i === 0 ? "on" : undefined}>
                        <p className="display display-word bw-w">{c.word}</p>
                        <div className="bw-d">
                          <h3 className="display display-step">{c.title}</h3>
                          <p>{c.body}</p>
                        </div>
                        <Slip chapter={i} t={t} />
                      </li>
                    ))}
                  </ol>
                </div>
              </div>
              <div className="st-r">
                <HeldSlip t={t} />
              </div>
            </div>
          </div>
        </HeldStory>
        {/* The header's text links are hidden on phones, so About has this way in too; outside the hold, so phones keep it. */}
        <div className="wrap">
          <p className="story-about">
            <a className="text-link" href="#about">
              About your coach
            </a>
          </p>
        </div>

        <section className="sec" id="about">
          <Reveal className="wrap">
            <div className="ln-x" />
            <div className="g">
              <div className="c s12 cin about-cin">
                <Image
                  src="/about/stage.jpg"
                  alt="Maddox on stage at an OCB natural bodybuilding show, second from left"
                  width={2400}
                  height={1600}
                  sizes="(max-width: 1320px) 90vw, 1190px"
                  className="cimg"
                />
                <div className="cin-in">
                  <h2 className="display display-section sd-w">
                    <Words text="Meet the coach" />
                  </h2>
                </div>
              </div>
              <div className="c s12">
                <p className="cred">OCB Pro Bodybuilder</p>
                <p className="bio sd">{BIO}</p>
              </div>
            </div>
          </Reveal>
        </section>

        <PricingSection />

        <section className="sec" id="faq">
          <Reveal className="wrap">
            <div className="ln-x" />
            <div className="g">
              <div className="c s4">
                <p className="lbl sd">
                  <span>FAQ</span>
                </p>
                <h2 className="display display-section sd-w">
                  <Words text="Before you apply." />
                </h2>
              </div>
              <div className="c s8">
                <div className="faq">
                  {FAQ.map((f, i) => (
                    <details key={f.q} open={i === 0}>
                      <summary>{f.q}</summary>
                      <div className="faq-a">{typeof f.a === "string" ? <p>{f.a}</p> : f.a}</div>
                    </details>
                  ))}
                </div>
              </div>
            </div>
          </Reveal>
        </section>
      </main>

      <footer className="ft sec">
        <div className="wrap">
          <div className="g">
            <div className="c s12 ft-logo-c">
              <Image src="/brand/logo-wordmark-on-dark.svg" alt="777 Training and Nutrition" width={225} height={44} className="ft-logo" />
            </div>
            <div className="c s12">
              <FooterLinks />
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
