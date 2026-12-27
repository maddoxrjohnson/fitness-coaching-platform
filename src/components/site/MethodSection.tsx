import { exampleTicket } from "@/lib/site/example-ticket";
import HeldStory from "./HeldStory";
import { HeldSlip, Slip } from "./MethodSlips";

/** The method's four steps: a big word, its headline and one line (brand guide, Public site). Each carries its own slip. */
const CHAPTERS = [
  {
    word: "Sign up",
    title: "You sign up",
    body: "Pick a plan and pay, then tell me about your goals, food, schedule and health on a form. If I can't take you on, you get a full refund.",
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
    body: "You check in with photos and a short update. I read it and write every change into your plan. Your photos are never posted without your written permission.",
  },
];

/** How it works: the four steps, each with its own example slip, and the one slip that shows while the section is held. */
export default function MethodSection() {
  const t = exampleTicket();
  return (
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
            <HeldSlip steps={CHAPTERS.map((c) => c.word)} t={t} />
          </div>
        </div>
      </div>
    </HeldStory>
  );
}
