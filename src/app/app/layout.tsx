import Image from "next/image";
import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import { getDb } from "@/db/client";
import { alertsFailure, getAlertsState } from "@/lib/alerts/state";
import { countNewApplications } from "@/lib/applications/store";
import { countNewPayments } from "@/lib/billing/payment-notice";
import { type BillingAlertClient, billingAlerts } from "@/lib/billing/summary";
import { getInboxStatus } from "@/lib/checkins/inbox-status";
import { inboxNotice } from "@/lib/checkins/inbox-notice";
import { newIntakes } from "@/lib/intake/notice";
import { countNewWaitlistEntries } from "@/lib/billing/waitlist";
import { countNewQuestions } from "@/lib/questions/store";
import { signOutAction } from "@/app/sign-in/actions";
import CheckInboxNowForm from "@/components/dashboard/CheckInboxNowForm";
import ThemeToggle, { ThemeScript } from "@/components/dashboard/ThemeToggle";
import { coachAccess } from "@/lib/auth";
import { accessFor } from "@/lib/auth/access";
import { getNow, isCoachOnly, isDemo } from "@/lib/demo";
import { googleStore } from "@/lib/google/env";

// The session is read inside <Suspense> (Cache Components), and nothing under /app renders until it passes.
async function Gate({ children }: { children: React.ReactNode }) {
  const access = await coachAccess();
  if (access === "not-found") notFound();
  if (access === "needs-sign-in") redirect("/sign-in");
  if (access === "not-configured") {
    return (
      <div className="dash-shell">
        <p className="dash-muted">Sign-in is not set up on this server, so the coach app is unavailable.</p>
      </div>
    );
  }
  return children;
}

async function SignOut() {
  if ((await coachAccess()) !== "signed-in") return null;
  return (
    <form action={signOutAction}>
      <button type="submit" className="dash-btn dash-btn-ghost">
        Sign out
      </button>
    </form>
  );
}

// The Pipeline link, with how many applications are unread. Only for a signed-in coach, and never fails the page if the count cannot be read.
async function PipelineLink() {
  await connection();
  // "open" (the demo) has the same access as a signed-in coach.
  const access = await coachAccess();
  const count = access === "signed-in" || access === "open" ? await getDb().then(countNewApplications).catch(() => 0) : 0;
  return (
    <Link href="/app/pipeline" className="dash-muted">
      Pipeline
      {count > 0 ? (
        <span className="dash-badge ml-2" aria-label={`${count} new`}>
          {count}
        </span>
      ) : null}
    </Link>
  );
}

// The Questions link, with how many questions are not marked answered and waitlist entries not yet marked seen; as
// PipelineLink.
async function QuestionsLink() {
  await connection();
  const access = await coachAccess();
  const count =
    access === "signed-in" || access === "open"
      ? await getDb()
          .then(async (db) => (await countNewQuestions(db)) + (await countNewWaitlistEntries(db)))
          .catch(() => 0)
      : 0;
  return (
    <Link href="/app/questions" className="dash-muted">
      Questions
      {count > 0 ? (
        <span className="dash-badge ml-2" aria-label={`${count} new`}>
          {count}
        </span>
      ) : null}
    </Link>
  );
}

// The check-in importer's last pass, when it needs the coach (sign-in expired, a problem, zips waiting, or stopped).
// Only for a signed-in coach; a status that cannot be read shows nothing rather than failing the page.
async function InboxNotice() {
  await connection();
  const access = await coachAccess();
  if (access !== "signed-in" && access !== "open") return null;
  const status = await getDb().then(getInboxStatus).catch(() => null);
  let store: "disk" | "db";
  try {
    store = googleStore();
  } catch {
    // A bad GOOGLE_STORE fails every Google call with its own message; the notice only needs a best guess.
    store = isCoachOnly() ? "db" : "disk";
  }
  const notice = inboxNotice(status, new Date(), store);
  if (!notice) return null;
  return (
    <div className="dash-panel mx-7 mb-3 px-4 py-3" role="status">
      <p className="dash-err text-[13px]">{notice.text}</p>
      {notice.command ? <code className="dash-muted mt-1 block text-[12px]">{notice.command}</code> : null}
      {notice.link ? (
        <Link href={notice.link.href} className="mt-1 inline-block text-[13px] underline underline-offset-4">
          {notice.link.text}
        </Link>
      ) : null}
      {notice.checkNow ? (
        <div className="mt-2">
          <CheckInboxNowForm />
        </div>
      ) : null}
    </div>
  );
}

// The coach alerts email failed after its last success (alerts on). Only for a signed-in coach; a state that cannot be
// read shows nothing rather than failing the page.
async function AlertsNotice() {
  await connection();
  if ((await coachAccess()) !== "signed-in") return null;
  const state = await getDb()
    .then(getAlertsState)
    .catch(() => null);
  const message = state ? alertsFailure(state) : null;
  if (!message) return null;
  return (
    <div className="dash-panel mx-7 mb-3 px-4 py-3" role="status">
      <p className="dash-err text-[13px]">Alerts could not be sent ({message}). The next check tries again.</p>
      <Link href="/app/settings#alerts" className="mt-1 inline-block text-[13px] underline underline-offset-4">
        Alerts on Settings
      </Link>
    </div>
  );
}

const MAX_NAMED = 5;

// The clients a banner part names, each linking to that panel of its client page; past five, the rest are counted.
// `total` is how many there are when `rows` holds only the first ones.
function Named({ rows, panel = "billing", total = rows.length }: { rows: BillingAlertClient[]; panel?: "billing" | "intake"; total?: number }) {
  const shown = rows.slice(0, MAX_NAMED);
  return (
    <>
      {shown.map((c, i) => (
        <span key={c.id}>
          {i > 0 ? ", " : ""}
          <Link href={`/app?client=${c.id}#${panel}`} className="underline underline-offset-4">
            {c.name}
          </Link>
        </span>
      ))}
      {total > shown.length ? ` and ${total - shown.length} more` : ""}
    </>
  );
}

// Payments recorded since the coach last opened the Pipeline, failed renewals, and plans ended or cancelling (clients
// at an onboarding, active or lapsed stage). Only for a signed-in coach; counts that cannot be read show nothing
// rather than failing the page.
async function PaymentNotice() {
  await connection();
  const access = await coachAccess();
  if (access !== "signed-in" && access !== "open") return null;
  const db = await getDb().catch(() => null);
  if (!db) return null;
  const count = await countNewPayments(db).catch(() => 0);
  const alerts = await billingAlerts(db, getNow()).catch(() => ({ problems: [], endedOrCancelling: [] }));
  const problems = alerts.problems.length;
  const ending = alerts.endedOrCancelling.length;
  if (count === 0 && problems === 0 && ending === 0) return null;
  return (
    <div className="dash-panel mx-7 mb-3 flex flex-col gap-1 px-4 py-3" role="status">
      {count > 0 ? (
        <p className="m-0 text-[13px]">
          {count === 1 ? "1 new payment" : `${count} new payments`}.{" "}
          <Link href="/app/pipeline" className="underline underline-offset-4">
            Open the Pipeline
          </Link>
        </p>
      ) : null}
      {problems > 0 ? (
        <p className="m-0 text-[13px]">
          {problems === 1 ? "1 payment problem" : `${problems} payment problems`}
          {": "}
          <Named rows={alerts.problems} />.
        </p>
      ) : null}
      {ending > 0 ? (
        <p className="m-0 text-[13px]">
          {ending === 1 ? "1 plan ended or cancelling" : `${ending} plans ended or cancelling`}
          {": "}
          <Named rows={alerts.endedOrCancelling} />.
        </p>
      ) : null}
    </div>
  );
}

// Intakes the coach has not marked read, from clients whose payment has gone through. Only for a signed-in coach; a
// count that cannot be read shows nothing rather than failing the page.
async function IntakeNotice() {
  await connection();
  const access = await coachAccess();
  if (access !== "signed-in" && access !== "open") return null;
  const db = await getDb().catch(() => null);
  const fresh = db ? await newIntakes(db).catch(() => null) : null;
  if (!fresh || fresh.total === 0) return null;
  return (
    <div className="dash-panel mx-7 mb-3 px-4 py-3" role="status">
      <p className="m-0 text-[13px]">
        {fresh.total === 1 ? "New intake from " : "New intakes from "}
        <Named rows={fresh.named} panel="intake" total={fresh.total} />.
      </p>
    </div>
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  // Environment only (no session read): a disabled demo is a plain 404.
  if (accessFor(undefined) === "not-found") notFound();
  return (
    <div className="dash">
      <ThemeScript />
      <div className="dash-top">
        <Link href="/app" aria-label="777 Training and Nutrition, coach home">
          <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo logo-on-dark" loading="eager" />
          <Image src="/brand/logo-wordmark-colour.svg" alt="" width={225} height={44} className="site-logo logo-on-light" loading="eager" />
        </Link>
        <span className="grow" />
        <Suspense
          fallback={
            <Link href="/app/pipeline" className="dash-muted">
              Pipeline
            </Link>
          }
        >
          <PipelineLink />
        </Suspense>
        <Suspense
          fallback={
            <Link href="/app/questions" className="dash-muted">
              Questions
            </Link>
          }
        >
          <QuestionsLink />
        </Suspense>
        <Link href="/app/pricing" className="dash-muted">
          Pricing
        </Link>
        <Link href="/app/templates" className="dash-muted">
          Templates
        </Link>
        <Link href="/app/settings" className="dash-muted">
          Settings
        </Link>
        {isDemo() ? (
          <span className="dash-badge">Demo data. Clock frozen at Monday 26 October, 2:10 PM Eastern.</span>
        ) : null}
        <ThemeToggle />
        <Suspense fallback={null}>
          <SignOut />
        </Suspense>
      </div>
      <Suspense fallback={null}>
        <InboxNotice />
      </Suspense>
      <Suspense fallback={null}>
        <AlertsNotice />
      </Suspense>
      <Suspense fallback={null}>
        <PaymentNotice />
      </Suspense>
      <Suspense fallback={null}>
        <IntakeNotice />
      </Suspense>
      <Suspense
        fallback={
          <div className="dash-shell">
            <p className="dash-muted">Loading</p>
          </div>
        }
      >
        <Gate>{children}</Gate>
      </Suspense>
    </div>
  );
}
