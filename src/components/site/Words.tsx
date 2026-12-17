import { type CSSProperties, Fragment } from "react";

/**
 * A headline's words, each in a mask so it can rise into place (the motion is CSS, under `html.m`). The spaces stay
 * plain text between the words, so the heading's text (and its accessible name) is the sentence as written.
 */
export default function Words({ text }: { text: string }) {
  return text.split(" ").map((word, i) => (
    <Fragment key={i}>
      {i > 0 ? " " : null}
      <span className="w">
        <span className="wi" style={{ "--i": i } as CSSProperties}>
          {word}
        </span>
      </span>
    </Fragment>
  ));
}
