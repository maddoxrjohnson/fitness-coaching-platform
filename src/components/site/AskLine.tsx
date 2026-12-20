import Link from "next/link";

/** Under a message that says to write on WhatsApp, for someone who doesn't have the number yet. */
export default function AskLine() {
  return (
    <p className="m-0">
      Not on WhatsApp with me yet?{" "}
      <Link className="underline underline-offset-4 text-[var(--color-link)]" href="/ask">
        Ask a question
      </Link>{" "}
      here instead.
    </p>
  );
}
