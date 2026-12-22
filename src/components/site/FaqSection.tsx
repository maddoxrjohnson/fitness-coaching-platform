import type { ReactNode } from "react";
import CheckinPhotos from "./CheckinPhotos";
import Reveal from "./Reveal";
import Words from "./Words";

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

/** The FAQ: the questions as native expandable rows, the first one open. */
export default function FaqSection() {
  return (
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
  );
}
