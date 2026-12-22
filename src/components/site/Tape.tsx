import TapeStrip from "./TapeStrip";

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
export default function Tape() {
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
