import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { draftIsOver } from "@/components/intake/draft";
import ForgetDraft from "@/components/intake/ForgetDraft";
import IntakeForm from "@/components/intake/IntakeForm";
import PaymentWait from "@/components/intake/PaymentWait";
import AskLine from "@/components/site/AskLine";
import FormLoading from "@/components/site/FormLoading";
import SiteFooter from "@/components/site/SiteFooter";
import { getDb } from "@/db/client";
import { latestDate } from "@/lib/intake/dates";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { type IntakeLinkState, intakeLink } from "@/lib/intake/submit";
import { intakeDraftKey } from "@/lib/intake/token";
import { errorFields } from "@/lib/log/error-fields";
import { WAIVER } from "@/lib/intake/waiver";
import { PORTAL_LINK_TEXT, portalLoginUrl } from "@/lib/site/portal";
import { submitIntakeAction } from "./actions";

export const metadata: Metadata = {
  title: "Your intake",
  description: "Tell me about your training and goal, and sign the health waiver.",
  // The link's token must never reach another site through the Referer header.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const muted = "m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]";
const link = "underline underline-offset-4 text-[var(--color-link)]";

/** For a monthly payer, as /checkout/done shows it: the portal link is set at build. */
function Portal() {
  const portal = portalLoginUrl();
  return portal ? (
    <p className="m-0">
      On a monthly plan, you can update how you pay or cancel at any time:{" "}
      <a className={link} href={portal}>
        {PORTAL_LINK_TEXT}
      </a>
      .
    </p>
  ) : null;
}

// The link from Stripe after paying (or one the coach sent). Only the token's hash is stored; the page finds the
// checkout by it and shows the form only once Stripe has reported the payment as made or settling.
async function Intake({ searchParams }: { searchParams: PageProps<"/intake">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const token = first(sp.t) ?? "";
  let state: IntakeLinkState | "error";
  let waitlist = false;
  try {
    ({ state, waitlist } = await intakeLink(await getDb(), token));
  } catch (err) {
    // The error name and code only, as the action logs it.
    console.error("intake page failed", errorFields(err));
    state = "error";
  }
  const draftKey = intakeDraftKey(token) ?? "";
  return (
    <>
      {draftKey && draftIsOver(state) ? <ForgetDraft draftKey={draftKey} /> : null}
      <LinkPage state={state} waitlist={waitlist} token={token} draftKey={draftKey} thisYear={Number(latestDate(new Date()).slice(0, 4))} />
    </>
  );
}

function LinkPage({ state, waitlist, token, draftKey, thisYear }: { state: IntakeLinkState | "error"; waitlist: boolean; token: string; draftKey: string; thisYear: number }) {
  switch (state) {
    case "error":
      return (
        <>
          <h1 className="display display-md m-0">Something went wrong</h1>
          <p className={muted}>This page could not load. Try again in a minute; your link still works.</p>
        </>
      );
    case "invalid":
      return (
        <>
          <h1 className="display display-md m-0">{INTAKE_DONE.invalid.heading}</h1>
          <p className={muted}>{INTAKE_DONE.invalid.text}</p>
          <AskLine />
        </>
      );
    case "expired":
      return (
        <>
          <h1 className="display display-md m-0">{INTAKE_DONE.expired.heading}</h1>
          <p className={muted}>{INTAKE_DONE.expired.text}</p>
          <AskLine />
        </>
      );
    case "confirming":
      return (
        <>
          <h1 className="display display-md m-0">{INTAKE_DONE.confirming.heading}</h1>
          <PaymentWait className={muted} />
        </>
      );
    case "repeat":
      return (
        <>
          <h1 className="display display-md m-0">{INTAKE_DONE.repeat.heading}</h1>
          <p className={muted}>{INTAKE_DONE.repeat.text}</p>
          <Portal />
        </>
      );
    case "waitlisted":
      return (
        <>
          <h1 className="display display-md m-0">{INTAKE_DONE.waitlisted.heading}</h1>
          <p className={muted}>{INTAKE_DONE.waitlisted.text}</p>
        </>
      );
    case "submitted":
      return (
        <>
          <h1 className="display display-md m-0">{INTAKE_DONE.submitted.heading}</h1>
          <p className={muted}>{INTAKE_DONE.submitted.text}</p>
          <Portal />
        </>
      );
    case "form":
      return (
        <IntakeForm
          action={submitIntakeAction}
          token={token}
          draftKey={draftKey}
          waiver={WAIVER.text}
          waiverVersion={WAIVER.version}
          waiverSha256={WAIVER.sha256}
          thisYear={thisYear}
          intro={
            <>
              <h1 className="display display-md m-0">Tell me about you</h1>
              {/* A waitlist entry's form says so first, in place of the thanks for signing up. */}
              {waitlist ? <p className={muted}>My spots are full, so this puts you on the waitlist. No payment was taken.</p> : null}
              <p className={muted}>
                {waitlist ? "Fill this out so I can get you started as soon as a spot opens." : "Thanks for signing up. Fill this out so I can get you started as soon as possible."}
              </p>
            </>
          }
          portal={<Portal />}
        />
      );
  }
}

export default function Page({ searchParams }: PageProps<"/intake">) {
  return (
    <>
      <main className="surface-felt sign-in">
        <header className="site-header">
          <Link href="/" aria-label="777 Training and Nutrition, home">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </Link>
        </header>
        <section className="surface-panel sign-in-panel intake-panel">
          <Suspense fallback={<FormLoading />}>
            <Intake searchParams={searchParams} />
          </Suspense>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
