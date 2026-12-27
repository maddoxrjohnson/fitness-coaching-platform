import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import { CHECKOUT_KEPT } from "@/components/checkout/kept-details";
import { draftIsOver } from "@/components/intake/draft";
import ForgetDraft from "@/components/intake/ForgetDraft";
import IntakeForm from "@/components/intake/IntakeForm";
import IntakeIntro from "@/components/intake/IntakeIntro";
import PaymentWait from "@/components/intake/PaymentWait";
import AskLine from "@/components/site/AskLine";
import FormLoading from "@/components/site/FormLoading";
import PanelPage from "@/components/site/PanelPage";
import { getDb } from "@/db/client";
import { latestDate } from "@/lib/intake/dates";
import { INTAKE_DONE } from "@/lib/intake/done-text";
import { type IntakeLinkState, type IntakePayment, intakeLink } from "@/lib/intake/submit";
import { intakeDraftKey } from "@/lib/intake/token";
import { errorFields } from "@/lib/log/error-fields";
import { WAIVER } from "@/lib/intake/waiver";
import { firstParam } from "@/lib/site/first-param";
import { PORTAL_LINK_TEXT, portalLoginUrl } from "@/lib/site/portal";
import { submitIntakeAction } from "./actions";

export const metadata: Metadata = {
  title: "Your intake",
  description: "Tell me about your training and goal, and sign the health waiver.",
  // The link's token must never reach another site through the Referer header.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const muted = "m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]";
const link = "underline underline-offset-4 text-[var(--color-link)]";

/** For a payer whose plan renews, as /checkout/done shows it: the portal link is set at build. */
function Portal() {
  const portal = portalLoginUrl();
  return portal ? (
    <p className="m-0">
      If your plan renews, you can update how you pay or cancel at any time:{" "}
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
  const token = firstParam(sp.t) ?? "";
  let state: IntakeLinkState | "error";
  let payment: IntakePayment | null = null;
  let lastDay: string | null = null;
  try {
    ({ state, payment, lastDay } = await intakeLink(await getDb(), token));
  } catch (err) {
    // The error name and code only, as the action logs it.
    console.error("intake page failed", errorFields(err));
    state = "error";
  }
  const draftKey = intakeDraftKey(token) ?? "";
  return (
    <>
      {/* The payment form kept their details for a way back from Stripe; here they are past it. */}
      <ForgetDraft draftKey={CHECKOUT_KEPT} />
      {draftKey && draftIsOver(state) ? <ForgetDraft draftKey={draftKey} /> : null}
      <LinkPage state={state} payment={payment} lastDay={lastDay} token={token} draftKey={draftKey} thisYear={Number(latestDate(new Date()).slice(0, 4))} />
    </>
  );
}

type LinkPageProps = { state: IntakeLinkState | "error"; payment: IntakePayment | null; lastDay: string | null; token: string; draftKey: string; thisYear: number };

function LinkPage({ state, payment, lastDay, token, draftKey, thisYear }: LinkPageProps) {
  if (state === "form") {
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
            <IntakeIntro payment={payment} lastDay={lastDay} />
          </>
        }
        portal={<Portal />}
      />
    );
  }
  if (state === "error") {
    return (
      <>
        <h1 className="display display-md m-0">Something went wrong</h1>
        <p className={muted}>This page could not load. Try again in a minute; your link still works.</p>
      </>
    );
  }
  const done = INTAKE_DONE[state];
  return (
    <>
      <h1 className="display display-md m-0">{done.heading}</h1>
      {state === "confirming" ? <PaymentWait className={muted} /> : <p className={muted}>{done.text}</p>}
      {done.portal ? <Portal /> : null}
      {done.ask ? <AskLine /> : null}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/intake">) {
  return (
    <PanelPage panelClass="intake-panel">
      <Suspense fallback={<FormLoading />}>
        <Intake searchParams={searchParams} />
      </Suspense>
    </PanelPage>
  );
}
