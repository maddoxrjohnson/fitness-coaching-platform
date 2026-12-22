import { HONEYPOT } from "@/lib/site/honeypot";

/** Hidden from people and assistive tech; bots fill it. */
export default function Honeypot() {
  return (
    <div aria-hidden="true" style={{ position: "absolute", left: "-9999px" }}>
      <label>
        Leave this empty
        <input name={HONEYPOT} tabIndex={-1} autoComplete="off" />
      </label>
    </div>
  );
}
