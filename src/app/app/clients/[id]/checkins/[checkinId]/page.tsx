import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { markReviewedAction } from "@/app/app/actions";
import StatusBadge from "@/components/dashboard/StatusBadge";
import WeekReviewed from "@/components/dashboard/WeekReviewed";
import { checkinLabel, Compare, PhotoGrid } from "@/components/dashboard/checkins/CheckinPhotos";
import QuestionnaireMessage, { Original } from "@/components/dashboard/checkins/QuestionnaireMessage";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { getCheckinView } from "@/lib/checkins/checkin-view";

type Params = { id: string; checkinId: string };
type Search = Record<string, string | string[] | undefined>;

const fullTime = (at: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long", month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(at);

async function Checkin({ params, searchParams }: { params: Promise<Params>; searchParams: Promise<Search> }) {
  await connection();
  // The /app layout renders in parallel with this page, so the page checks access itself before any data.
  await requireCoach();
  const { id, checkinId } = await params;
  const { compare } = await searchParams;
  const view = await getCheckinView(await getDb(), id, checkinId, typeof compare === "string" ? compare : null);
  if (!view) notFound();

  const { client, checkin } = view;
  const tz = client.timezone;
  const path = `/app/clients/${client.id}/checkins`;
  // markReviewed marks every unreviewed check-in of the client, so say so when that is more than this one.
  const othersToReview = view.all.filter((c) => !c.reviewed && c.id !== checkin.id).length;
  const earlier = view.all.slice(0, view.all.findIndex((c) => c.id === checkin.id));

  return (
    <div className="dash-shell">
      <section className="dash-main">
        <div>
          <Link href={`/app?client=${client.id}`} className="dash-muted text-[13px] underline underline-offset-4">
            Back to {client.name}
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Week {checkin.week}</h1>
            <StatusBadge status={checkin.reviewed ? "done" : "to_review"} />
          </div>
          <p className="dash-muted m-0 mt-1.5">Sent {fullTime(checkin.receivedAt, tz)}, the client&apos;s time.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {view.previous ? (
            <Link className="dash-btn dash-btn-ghost" href={`${path}/${view.previous.id}`}>
              Previous: week {view.previous.week}
            </Link>
          ) : null}
          {view.next ? (
            <Link className="dash-btn dash-btn-ghost" href={`${path}/${view.next.id}`}>
              Next: week {view.next.week}
            </Link>
          ) : null}
          <span className="grow" />
          {checkin.reviewed ? null : (
            <form action={markReviewedAction}>
              <input type="hidden" name="clientId" value={client.id} />
              <button type="submit" className="dash-btn dash-btn-primary">
                Mark reviewed
              </button>
            </form>
          )}
        </div>
        {!checkin.reviewed && othersToReview > 0 ? (
          <p className="dash-muted m-0 text-[13px]">
            {othersToReview === 1 ? "Also marks the other unreviewed one." : `Also marks the other ${othersToReview} unreviewed.`}
          </p>
        ) : null}

        <details>
          <summary className="cursor-pointer">All check-ins ({view.all.length})</summary>
          <ol className="m-0 mt-2 flex list-none flex-col gap-1 p-0">
            {[...view.all].reverse().map((c) => (
              <li key={c.id}>
                {c.id === checkin.id ? (
                  <span className="font-semibold">{checkinLabel(c, tz)} (this one)</span>
                ) : (
                  <Link className="underline underline-offset-4" href={`${path}/${c.id}`}>
                    {checkinLabel(c, tz)}
                  </Link>
                )}
                {c.reviewed ? null : <span className="dash-muted"> (to review)</span>}
              </li>
            ))}
          </ol>
        </details>

        <hr className="dash-hr" />

        <WeekReviewed week={view.reviewed} showWeekNumber={view.reviewed?.week !== checkin.week} />

        <hr className="dash-hr" />

        <div className="flex flex-col gap-3">
          <h2 className="m-0 text-[14px] font-semibold">Photos</h2>
          <PhotoGrid clientId={client.id} checkinId={checkin.id} week={checkin.week} photos={view.photos} tz={tz} imported={checkin.source === "import"} />
        </div>

        <hr className="dash-hr" />

        <div className="flex flex-col gap-3">
          <h2 className="m-0 text-[14px] font-semibold">Compare</h2>
          <Compare
            path={`${path}/${checkin.id}`}
            week={checkin.week}
            photos={view.photos}
            tz={tz}
            against={view.compare?.checkin ?? null}
            againstPhotos={view.compare?.photos ?? []}
            earlier={earlier}
          />
        </div>

        <hr className="dash-hr" />

        <div className="flex flex-col gap-5">
          <h2 className="m-0 text-[14px] font-semibold">Questionnaire</h2>
          {view.questionnaires.length > 0 ? (
            view.questionnaires.map((m) => <QuestionnaireMessage key={m.id} clientId={client.id} message={m} sent={fullTime(m.sentAt, tz)} removesCheckin={checkin.source === "import" && view.photos.length === 0 && view.questionnaires.length === 1} />)
          ) : checkin.body ? (
            <Original text={checkin.body} edited={false} />
          ) : (
            <p className="dash-muted m-0">No questionnaire.</p>
          )}
        </div>
      </section>
    </div>
  );
}

export default function Page(props: { params: Promise<Params>; searchParams: Promise<Search> }) {
  return (
    <Suspense
      fallback={
        <div className="dash-shell">
          <p className="dash-muted">Loading check-in</p>
        </div>
      }
    >
      <Checkin params={props.params} searchParams={props.searchParams} />
    </Suspense>
  );
}
