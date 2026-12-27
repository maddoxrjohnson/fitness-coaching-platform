import type { ReactNode } from "react";
import Arrow from "./Arrow";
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
        <p>I only use your photos to coach you. They are never posted without your written permission.</p>
      </>
    ),
  },
  {
    q: "What if you can't take me on?",
    a: "Every client gets the attention they need, so I keep a hard limit on how many I coach at once. If I read your form and don't think my coaching is the best fit for you, I'll tell you and refund you in full.",
  },
  {
    q: "How do I reach you?",
    a: (
      <>
        <p>Before you sign up, send me a question or request a free 15-minute call, and I&apos;ll reply by email. Once you&apos;re a client, message me on WhatsApp.</p>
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
              <Words text="Before you sign up." />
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
          <div className="c s12 faq-go">
            <p className="cred">Ready, or still not sure?</p>
            <div className="ctas">
              <a className="btn btn-p" href="#pricing">
                See plans
                <Arrow />
              </a>
              <a className="btn" href="/ask">
                Ask a question
              </a>
            </div>
          </div>
        </div>
      </Reveal>
    </section>
  );
}
