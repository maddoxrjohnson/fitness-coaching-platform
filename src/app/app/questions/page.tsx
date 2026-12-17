import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import DeleteQuestionForm from "@/components/dashboard/questions/DeleteQuestionForm";
import OfferSpotButton from "@/components/dashboard/questions/OfferSpotButton";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { listWaitlist, purgeWaitlistOnLoad, type WaitlistEntry } from "@/lib/billing/waitlist";
import { COACH_TIMEZONE, getNow } from "@/lib/demo";
import { listQuestions, purgeOnQuestionsLoad, type QuestionRow } from "@/lib/questions/store";
import { capacityLine } from "@/lib/site/capacity";
import { capacityStatus } from "@/lib/site/capacity-store";
import { markWaitlistSeenAction, setQuestionAnsweredAction } from "../question-actions";

const when = new Intl.DateTimeFormat("en-US", {
  timeZone: COACH_TIMEZONE,
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "numeric",
  minute: "2-digit",
});

const day = new Intl.DateTimeFormat("en-US", { timeZone: COACH_TIMEZONE, day: "numeric", month: "short", year: "numeric" });

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * A mail link to the asker. The address passed the site's loose check, which allows characters such as "?" and "&"
 * that would start a mail link's own fields, so everything but the at sign is escaped.
 */
const mailto = (email: string) => `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}`;

// Sets the question to answered (`to` true) or back to new.
function AnsweredButton({ id, to }: { id: string; to: boolean }) {
  return (
    <form action={setQuestionAnsweredAction}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="answered" value={to ? "1" : "0"} />
      <button type="submit" className="dash-btn dash-btn-ghost">
        {to ? "Mark answered" : "Mark not answered"}
      </button>
    </form>
  );
}

function QuestionCard({ q }: { q: QuestionRow }) {
  const answered = q.answeredAt !== null;
  return (
    <article className="dash-panel flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h3 className="dash-display m-0 text-[22px]">{q.name}</h3>
        <span className="dash-muted">{when.format(q.createdAt)}</span>
        {answered ? null : <span className="dash-badge">New</span>}
      </div>
      <p className="m-0 break-words">
        <a href={mailto(q.email)} className="underline underline-offset-4">
          {q.email}
        </a>
      </p>
      <p className="m-0 whitespace-pre-wrap break-words">{q.body}</p>
      <div className="flex flex-wrap gap-3">
        <AnsweredButton id={q.id} to={!answered} />
      </div>
      <DeleteQuestionForm id={q.id} name={q.name} />
    </article>
  );
}

const planWanted = (e: WaitlistEntry) => (e.plan === "monthly" ? "Month to month" : `${e.months} months, paid upfront`);

const STATE: Record<WaitlistEntry["state"], (e: WaitlistEntry) => string> = {
  waiting: () => "Waiting",
  offered: (e) => `Offered, until ${e.offerEnds ? day.format(e.offerEnds) : ""}`,
  expired: () => "Offer expired",
  paying: () => "Paying",
};

// One waitlist entry: who, the plan they picked, how to reach them, and their intake answers and waiver, folded.
function WaitlistCard({ e }: { e: WaitlistEntry }) {
  const { intake } = e;
  return (
    <article className="dash-panel flex flex-col gap-3 p-5">
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
        <h3 className="dash-display m-0 text-[22px]">{e.name}</h3>
        <span className="dash-muted">Joined {when.format(e.waitlistedAt)}</span>
        {intake.seenAt === null ? <span className="dash-badge">New</span> : null}
        <span className="dash-muted">{STATE[e.state](e)}</span>
      </div>
      <p className="m-0">{planWanted(e)}</p>
      <p className="m-0 break-words">
        <a href={mailto(e.email)} className="underline underline-offset-4">
          {e.email}
        </a>
        {" · "}
        {e.phone}
      </p>
      <details>
        <summary className="cursor-pointer underline underline-offset-4">Intake answers</summary>
        <dl className="m-0 mt-3 flex flex-col gap-2 text-[14px]">
          {intake.answers.map((a) => (
            <div key={a.id}>
              <dt className="dash-muted text-[13px]">{a.label}</dt>
              <dd className={a.answer === null ? "dash-muted m-0" : "m-0 whitespace-pre-wrap break-words"}>{a.answer ?? "Not answered"}</dd>
            </div>
          ))}
        </dl>
        <p className="m-0 mt-3 text-[14px]">Asked for {WEEKDAYS[intake.askedWeekday]} check-ins.</p>
        <p className="m-0 mt-1 text-[14px]">
          Waiver signed by {intake.waiver.signedName}, {day.format(intake.waiver.signedAt)}, version {intake.waiver.version}.
          {intake.waiver.text ? null : " The signed text cannot be shown here."}
        </p>
        {intake.waiver.text ? (
          <details className="mt-1 text-[14px]">
            <summary className="cursor-pointer underline underline-offset-4">Show signed text</summary>
            <p className="dash-muted m-0 mt-2 max-w-[70ch] whitespace-pre-wrap">{intake.waiver.text}</p>
          </details>
        ) : null}
      </details>
      {/* While paying, the entry can be neither offered again nor deleted (offerSpot, deleteWaitlistEntry). */}
      {e.state === "paying" ? null : (
        <>
          <OfferSpotButton checkoutId={e.id} offered={e.state !== "waiting"} />
          <DeleteQuestionForm id={e.id} name={e.name} kind="waitlist" />
        </>
      )}
    </article>
  );
}

async function Questions() {
  await connection();
  await requireCoach();
  const db = await getDb();
  // Before the list is read, so purged questions do not show. Never in the demo; a failure is logged, not shown.
  await purgeOnQuestionsLoad(db, getNow());
  await purgeWaitlistOnLoad(db, getNow());
  const { fresh, answered } = await listQuestions(db);
  const waitlist = await listWaitlist(db, getNow());
  // The newest new entry's sent time: Mark seen marks up to it, so one arriving after this page loaded stays new.
  const unseen = waitlist.filter((e) => e.intake.seenAt === null).map((e) => e.intake.submittedAt.getTime());
  const newestNew = unseen.length ? new Date(Math.max(...unseen)) : null;
  const spots = await capacityStatus(db);

  return (
    <>
      <p className="m-0">
        {capacityLine(spots)}{" "}
        <Link href="/app/pricing#max-clients" className="underline underline-offset-4">
          {spots.max === null ? "Set max clients" : "Change max clients"}
        </Link>
      </p>

      <section id="waitlist" className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 className="m-0 text-[18px] font-semibold">Waitlist ({waitlist.length})</h2>
          {newestNew ? (
            <form action={markWaitlistSeenAction}>
              <input type="hidden" name="upTo" value={newestNew.toISOString()} />
              <button type="submit" className="dash-btn dash-btn-ghost">
                Mark seen
              </button>
            </form>
          ) : null}
        </div>
        <p className="dash-muted m-0 max-w-[60ch]">
          People who applied while your spots were full, in the order they joined, with their intake. Nothing has been charged. When a
          spot opens, Offer a spot makes a pay link for you to send them yourself. Once they pay, they become a client at Paid. An
          entry is deleted 12 months after it joins.
        </p>
        {waitlist.length === 0 ? (
          <p className="dash-muted m-0">Nobody is on the waitlist.</p>
        ) : (
          <div className="flex flex-col gap-5">
            {waitlist.map((e) => (
              <WaitlistCard key={e.id} e={e} />
            ))}
          </div>
        )}
      </section>

      <hr className="dash-hr" />
      <section className="flex flex-col gap-4">
        <h2 className="m-0 text-[18px] font-semibold">Questions ({fresh.length})</h2>
        {fresh.length === 0 ? (
          <p className="dash-muted m-0">No new questions.</p>
        ) : (
          <div className="flex flex-col gap-5">
            {fresh.map((q) => (
              <QuestionCard key={q.id} q={q} />
            ))}
          </div>
        )}
      </section>

      <hr className="dash-hr" />
      <details>
        <summary className="cursor-pointer text-[18px] font-semibold">Answered ({answered.length})</summary>
        <div className="mt-3 flex flex-col gap-5">
          {answered.length === 0 ? <p className="dash-muted m-0 text-[13px]">Nothing answered yet.</p> : null}
          {answered.map((q) => (
            <QuestionCard key={q.id} q={q} />
          ))}
        </div>
      </details>
    </>
  );
}

export default function Page() {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <Link href="/app" className="dash-muted">
          Back to clients
        </Link>
        <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Questions</h1>
        <p className="dash-muted m-0">
          Questions sent from the site&apos;s Ask a question page, and the waitlist. Nothing here is sent to the people who asked or joined.
          Reply to them yourself. Questions are deleted 12 months after they arrive.
        </p>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <Questions />
        </Suspense>
      </section>
    </div>
  );
}
