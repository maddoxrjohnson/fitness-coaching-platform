import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import DeleteQuestionForm from "@/components/dashboard/questions/DeleteQuestionForm";
import DeleteSeveralForm from "@/components/dashboard/questions/DeleteSeveralForm";
import OfferSpotButton from "@/components/dashboard/questions/OfferSpotButton";
import Under18Badge from "@/components/dashboard/Under18Badge";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { WAITLIST_DELETE_MAX, listUnfinished, listWaitlist, purgeWaitlistOnLoad, type UnfinishedEntry, type WaitlistEntry } from "@/lib/billing/waitlist";
import { COACH_TIMEZONE, getNow } from "@/lib/demo";
import { mailto } from "@/lib/mailto";
import { listQuestions, pageNumber, purgeOnQuestionsLoad, type QuestionPage, type QuestionRow } from "@/lib/questions/store";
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

type Params = { new?: string | string[]; answered?: string | string[] };

// The first words of a question, on one line, to tell it apart in the list to tick.
const start = (body: string) => {
  const line = [...body.replace(/\s+/g, " ").trim()];
  return line.length > 90 ? `${line.slice(0, 90).join("").trimEnd()}...` : line.join("");
};

// "Delete several" for one page of a list of questions, above it so it is found without scrolling past 25 cards, then
// the page's questions and the links to the pages either side. `at` is the page of each list the address names, so
// moving in one keeps the other where it is. "Delete several" stays on the page with no rows too, keyed by the page
// asked for rather than the one shown: its "Deleted" line must outlive a delete that empties the list or its last page.
function QuestionList({ list, which, at }: { list: QuestionPage; which: "new" | "answered"; at: { new?: string; answered?: string } }) {
  const to = (page: number) => `/app/questions?${new URLSearchParams({ ...at, [which]: String(page) })}#${which}`;
  return (
    <div className="flex flex-col gap-5">
      <DeleteSeveralForm
        key={`delete-${at[which] ?? "1"}`}
        which={which}
        rows={list.rows.map((q) => ({ id: q.id, name: q.name, sent: when.format(q.createdAt), start: start(q.body) }))}
      />
      {list.total === 0 ? <p className="dash-muted m-0">{which === "new" ? "No new questions." : "Nothing answered yet."}</p> : null}
      {list.rows.map((q) => (
        <QuestionCard key={q.id} q={q} />
      ))}
      {list.pages > 1 ? (
        <nav aria-label={which === "new" ? "Pages of new questions" : "Pages of answered questions"} className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {list.page > 1 ? (
            <Link href={to(list.page - 1)} className="underline underline-offset-4">
              Previous page
            </Link>
          ) : null}
          <span className="dash-muted">
            Page {list.page} of {list.pages}
          </span>
          {list.page < list.pages ? (
            <Link href={to(list.page + 1)} className="underline underline-offset-4">
              Next page
            </Link>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}

const planWanted = (e: UnfinishedEntry) => (e.plan === "monthly" ? "Month to month" : `${e.months} months, paid upfront`);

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
              <dd className={a.answer === null ? "dash-muted m-0" : "m-0 whitespace-pre-wrap break-words"}>
                {a.answer ?? "Not answered"}
                {a.under18 ? <Under18Badge /> : null}
              </dd>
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

/**
 * The most unfinished sign-ups shown, the newest; a flood of them must not bury the questions below. Never more than one
 * "Delete several" takes (WAITLIST_DELETE_MAX), as it lists every one shown.
 */
const UNFINISHED_SHOWN = Math.min(30, WAITLIST_DELETE_MAX);

// People who joined while the spots were full but never sent the intake: how to reach them, before the purge. They
// count toward the waitlist's cap (WAITLIST_MAX), so a flood of them is cleared with "Delete several" rather than
// left to the purge. The wrapper and the form stay rendered when the list empties, so the form's "Deleted" line
// outlives a delete that clears it; with nothing in it, the wrapper hides and takes no gap.
function Unfinished({ entries }: { entries: UnfinishedEntry[] }) {
  const shown = entries.slice(0, UNFINISHED_SHOWN);
  const more = entries.length - shown.length;
  return (
    <div className="flex flex-col gap-3 empty:hidden">
      {entries.length === 0 ? null : (
        <>
          <h3 className="m-0 text-[16px] font-semibold">Not finished ({entries.length})</h3>
          <p className="dash-muted m-0 max-w-[60ch]">
            They filled in the first form but have not sent the intake, so they are not in the queue. Each one is deleted about a day
            after joining. They can still send the intake if they have that page open. Otherwise they start again on the site.
          </p>
        </>
      )}
      <DeleteSeveralForm
        which="unfinished"
        rows={shown.map((e) => ({ id: e.id, name: e.name, sent: `Joined ${when.format(e.waitlistedAt)}`, start: e.email }))}
      />
      {entries.length === 0 ? null : (
        <>
          <ul role="list" className="dash-panel m-0 flex list-none flex-col gap-4 p-5">
            {shown.map((e) => (
              <li key={e.id} className="flex flex-col gap-1">
                <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                  <span className="min-w-0 break-words font-semibold">{e.name}</span>
                  <span className="dash-muted">Joined {when.format(e.waitlistedAt)}</span>
                  <span className="dash-muted">{planWanted(e)}</span>
                </div>
                <p className="m-0 break-words">
                  <a href={mailto(e.email)} className="underline underline-offset-4">
                    {e.email}
                  </a>
                  {" · "}
                  {e.phone}
                </p>
              </li>
            ))}
          </ul>
          {more > 0 ? <p className="dash-muted m-0">And {more} more, older.</p> : null}
        </>
      )}
    </div>
  );
}

async function Questions({ searchParams }: { searchParams: Promise<Params> }) {
  await connection();
  await requireCoach();
  const params = await searchParams;
  const db = await getDb();
  // Before the list is read, so purged questions do not show. Never in the demo; a failure is logged, not shown.
  await purgeOnQuestionsLoad(db, getNow());
  await purgeWaitlistOnLoad(db, getNow());
  const { fresh, answered } = await listQuestions(db, { fresh: pageNumber(params.new), answered: pageNumber(params.answered) });
  const at = {
    ...(params.new === undefined ? {} : { new: String(pageNumber(params.new)) }),
    ...(params.answered === undefined ? {} : { answered: String(pageNumber(params.answered)) }),
  };
  const waitlist = await listWaitlist(db, getNow());
  const unfinished = await listUnfinished(db);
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
        {/* Above the cards, as for questions, and kept when the list empties so its "Deleted" line outlives the delete.
            Not an entry paying right now, which cannot be deleted; and at most as many as one delete takes, the latest to
            join, as a flood of entries comes after the real queue. */}
        <DeleteSeveralForm
          which="waitlist"
          rows={waitlist
            .filter((e) => e.state !== "paying")
            .slice(-WAITLIST_DELETE_MAX)
            .map((e) => ({ id: e.id, name: e.name, sent: `Joined ${when.format(e.waitlistedAt)}`, start: e.email }))}
        />
        {waitlist.length === 0 ? (
          <p className="dash-muted m-0">Nobody is on the waitlist.</p>
        ) : (
          <div className="flex flex-col gap-5">
            {waitlist.map((e) => (
              <WaitlistCard key={e.id} e={e} />
            ))}
          </div>
        )}
        <Unfinished entries={unfinished} />
      </section>

      <hr className="dash-hr" />
      <section id="new" className="flex flex-col gap-4">
        <h2 className="m-0 text-[18px] font-semibold">Questions ({fresh.total})</h2>
        <QuestionList list={fresh} which="new" at={at} />
      </section>

      <hr className="dash-hr" />
      {/* Open when the address names a page of it, as its own links do. */}
      <details id="answered" open={params.answered !== undefined || undefined}>
        <summary className="cursor-pointer text-[18px] font-semibold">Answered ({answered.total})</summary>
        <div className="mt-3">
          <QuestionList list={answered} which="answered" at={at} />
        </div>
      </details>
    </>
  );
}

export default function Page({ searchParams }: { searchParams: Promise<Params> }) {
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
          <Questions searchParams={searchParams} />
        </Suspense>
      </section>
    </div>
  );
}
