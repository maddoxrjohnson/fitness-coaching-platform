const muted = "m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]";

/**
 * What a page with a form shows until the form arrives. Without JavaScript it never does (it streams in, and BotID
 * needs a script to send it), so there it says so instead of only "Loading".
 */
export default function FormLoading() {
  return (
    <>
      <noscript>
        <p className="m-0">
          This page needs JavaScript. Turn it on in your browser and reload, or message me on Instagram,{" "}
          <a className="underline underline-offset-4 text-[var(--color-link)]" href="https://www.instagram.com/tripleseventraining">
            @tripleseventraining
          </a>
          .
        </p>
      </noscript>
      <p className={`${muted} noscript:hidden`}>Loading</p>
    </>
  );
}
