import Link from "next/link";
import { markReviewedAction } from "@/app/app/actions";
import type { BillingPanel as Billing } from "@/lib/billing/summary";
import type { IntakePanel as Intake } from "@/lib/intake/panel";
import type { TrayItem } from "@/lib/checkins/tray";
import type { ClientDetail as Detail, PoseOnePair } from "@/lib/dashboard/queries";
import { dayNamesOf } from "@/lib/plan/labels";
import { addDays, isDueDate, localDate, ruleOn } from "@/lib/checkins/schedule";
import { trayDays } from "@/lib/checkins/tray-days";
import { COACH_TIMEZONE } from "@/lib/demo";
import { photoUrl } from "@/lib/photos/serve";
import { checkinLabel, timeNote } from "./checkins/CheckinPhotos";
import HoldingTray from "./checkins/HoldingTray";
import NeedsReview from "./checkins/NeedsReview";
import HistoryList from "./HistoryList";
import ImportedPlanLog from "./ImportedPlanLog";
import BillingPanel from "./BillingPanel";
import IntakePanel from "./IntakePanel";
import ContactLine from "./ContactLine";
import ClientSheet from "./ClientSheet";
import MoveCheckin from "./MoveCheckin";
import WeekReviewed from "./WeekReviewed";
import WeeklyHistory from "./WeeklyHistory";
import WeightChart from "./WeightChart";

const shownItem = (m: TrayItem, tz: string) => ({
  id: m.id,
  kind: m.kind,
  sent: new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(m.sentAt),
  timeNote: timeNote(m.timeFlag),
  text: m.text,
  src: m.sha256 ? photoUrl(m.sha256, "view") : null,
  full: m.sha256 ? photoUrl(m.sha256, "full") : null,
  width: m.viewWidth,
  height: m.viewHeight,
});

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const listed = (words: string[]) => (words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`);

function tzName(tz: string, at: Date): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "long" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName")?.value ?? tz;
}

function PoseOneTile({ week, photo }: { week: number; photo: PoseOnePair["latest"] }) {
  if (!photo?.sha256) {
    return (
      <div className="dash-photo" style={{ background: "var(--color-surface-hover)" }}>
        Week {week}: no pose 1
      </div>
    );
  }
  return (
    <figure className="m-0">
      {/* eslint-disable-next-line @next/next/no-img-element -- coach-only photos come from /app/photos, never through next/image. */}
      <img className="block h-auto w-full" src={photoUrl(photo.sha256, "view")} width={photo.viewWidth ?? undefined} height={photo.viewHeight ?? undefined} loading="lazy" alt={`Week ${week}, pose 1`} />
      <figcaption className="dash-muted p-2 text-[13px]">Week {week}, pose 1</figcaption>
    </figure>
  );
}

/** Pose 1 of the latest check-in beside pose 1 of the check-in before it. */
function PoseOne({ pair, week, href }: { pair: PoseOnePair | null; week: number; href: string }) {
  return (
    <div>
      {pair?.latest ? (
        <div className="dash-photos max-w-[560px]">
          {pair.previous ? <PoseOneTile week={pair.previous.week} photo={pair.previous.photo} /> : null}
          <PoseOneTile week={week} photo={pair.latest} />
        </div>
      ) : (
        <p className="dash-muted m-0">{pair?.latestHasPhotos ? "Pose 1 of this check-in is not stored." : "This check-in has no photos."}</p>
      )}
      <Link className="dash-btn dash-btn-ghost mt-3" href={href}>
        Open check-in
      </Link>
    </div>
  );
}

export default function ClientDetail({
  detail,
  now,
  billing = null,
  intake = null,
  bringIn = false,
}: {
  detail: Detail;
  now: Date;
  billing?: Billing | null;
  intake?: Intake | null;
  /** Offer Bring in sheet: the client's sheet is linked and not converted yet. */
  bringIn?: boolean;
}) {
  const { latest } = detail;
  const sent = latest
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: detail.timezone,
        weekday: "long",
        hour: "numeric",
        minute: "2-digit",
      }).format(latest.receivedAt)
    : null;

  const coachTime = (at: Date | null) =>
    at
      ? new Intl.DateTimeFormat("en-US", {
          timeZone: COACH_TIMEZONE,
          weekday: "short",
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        }).format(at)
      : null;

  // The client's next usual check-in day by their schedule (today counts), to prefill the move form. Moves are left
  // out on purpose: a day already moved can be moved again, and a moved-to day cannot be moved from.
  const today = localDate(now, detail.timezone);
  let suggestedDate = today;
  for (let i = 0; i < 7 && !isDueDate(detail.schedule, suggestedDate, []); i++) suggestedDate = addDays(suggestedDate, 1);

  const rule = ruleOn(detail.schedule, today);
  const perDay = rule && rule.perDay > 1 ? ` (${rule.perDay} times a day)` : "";
  const checksIn = !rule
    ? "No check-in schedule set"
    : rule.days.length === 7
      ? `Checks in every day${perDay}`
      : `Checks in ${listed(rule.days.map((d) => `${WEEKDAYS[d]}s`))}${perDay}`;

  return (
    <>
      <div className="flex flex-wrap items-end gap-4">
        <div>
          <h1 className="dash-display m-0 text-[38px] leading-[1.05]">{detail.name}</h1>
          <p className="dash-muted m-0 mt-1.5">
            {latest ? `Week ${latest.week}. ` : ""}{checksIn}, {tzName(detail.timezone, now)}.
            {sent ? ` Last sent ${sent}.` : ""}
          </p>
          <ContactLine phone={detail.phone} email={detail.email} />
        </div>
        <span className="grow" />
        {bringIn ? (
          <Link className="dash-btn dash-btn-ghost" href={`/app/clients/${detail.id}/bring-in`}>
            Bring in sheet
          </Link>
        ) : null}
        <Link className="dash-btn dash-btn-ghost" href={`/app/clients/${detail.id}/checkins/settings`}>
          Check-in settings
        </Link>
        <Link className="dash-btn dash-btn-ghost" href={`/app/clients/${detail.id}/plan`}>
          Edit plan
        </Link>
        {latest && !latest.reviewed ? (
          <form action={markReviewedAction}>
            <input type="hidden" name="clientId" value={detail.id} />
            <button type="submit" className="dash-btn dash-btn-primary">
              Mark reviewed
            </button>
          </form>
        ) : null}
      </div>

      {detail.review.total > 0 ? <NeedsReview clientId={detail.id} review={detail.review} /> : null}

      {latest ? (
        <>
          <PoseOne pair={detail.poseOne} week={latest.week} href={`/app/clients/${detail.id}/checkins/${latest.id}`} />

          <hr className="dash-hr" />

          <div className="flex flex-wrap items-start gap-7">
            <div className="min-w-0 flex-[1_1_320px]">
              <h2 className="m-0 mb-2.5 text-[14px] font-semibold">Bodyweight, lb</h2>
              <WeightChart days={detail.tracker.days} weeks={detail.tracker.weeks} />
              <div className="mt-5">
                <WeekReviewed week={detail.tracker.reviewed} />
              </div>
            </div>
            <div className="min-w-0 flex-[1_1_320px]">
              <h2 className="m-0 mb-2.5 text-[14px] font-semibold">Message as sent</h2>
              <div className="max-w-[60ch] whitespace-pre-line">{latest.body || "No message text."}</div>
            </div>
          </div>
        </>
      ) : (
        <p className="dash-muted m-0">No check-ins yet.</p>
      )}

      {detail.tray.held.length > 0 || detail.tray.dismissed.length > 0 ? (
        <>
          <hr className="dash-hr" />
          <HoldingTray
            key={`tray-${detail.id}`}
            clientId={detail.id}
            days={trayDays(detail.tray.held, detail.timezone, (m) => shownItem(m, detail.timezone))}
            dismissed={detail.tray.dismissed.map((m) => shownItem(m, detail.timezone))}
            checkins={detail.checkinChoices.map((c) => ({ id: c.id, label: checkinLabel(c, detail.timezone) }))}
          />
        </>
      ) : null}

      <hr className="dash-hr" />

      <MoveCheckin key={`move-${detail.id}`} clientId={detail.id} exceptions={detail.exceptions} suggestedDate={suggestedDate} />

      <hr className="dash-hr" />

      <ClientSheet
        key={`sheet-${detail.id}`}
        clientId={detail.id}
        sheetFileId={detail.sheetFileId}
        planVersion={detail.planVersion}
        sheetPlanVersion={detail.sheetPlanVersion}
        sheetWritten={coachTime(detail.sheetWrittenAt)}
        trackerRead={coachTime(detail.tracker.readAt)}
        trackerIgnored={detail.tracker.ignored}
      />

      {billing ? (
        <>
          <hr className="dash-hr" />
          <BillingPanel key={`billing-${detail.id}`} clientId={detail.id} billing={billing} />
        </>
      ) : null}

      {intake ? (
        <>
          <hr className="dash-hr" />
          <IntakePanel clientId={detail.id} panel={intake} />
        </>
      ) : null}

      <hr className="dash-hr" />

      <div>
        <h2 className="m-0 mb-3 text-[14px] font-semibold">Weekly history</h2>
        <WeeklyHistory key={`weeks-${detail.id}`} clientId={detail.id} rows={detail.weeklyHistory} names={detail.plan ? dayNamesOf(detail.plan.days) : undefined} />
      </div>

      <hr className="dash-hr" />

      <div>
        <h2 className="m-0 mb-3 text-[14px] font-semibold">Plan history</h2>
        <HistoryList history={detail.history} names={detail.plan ? dayNamesOf(detail.plan.days) : undefined} />
      </div>

      {detail.importedLog.length > 0 ? (
        <div>
          <h2 className="m-0 mb-3 text-[14px] font-semibold">Imported plan log</h2>
          <ImportedPlanLog rows={detail.importedLog} />
        </div>
      ) : null}
    </>
  );
}
