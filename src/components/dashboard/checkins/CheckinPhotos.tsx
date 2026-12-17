import Form from "next/form";
import type { CheckinLink, PhotoSlot } from "@/lib/checkins/checkin-view";
import { poseChoices } from "@/lib/checkins/pose";
import { photoUrl } from "@/lib/photos/serve";
import PoseSelect from "./PoseSelect";
import ReturnToTray from "./ReturnToTray";

const TIME_NOTES: Record<string, string> = {
  repeated_hour: "Sent in the hour the clocks went back, so this time could be an hour off.",
  skipped_hour: "This time fell in the hour the clocks skipped, so it could be an hour off.",
  out_of_order: "Earlier than the message before it in the export.",
};

const PROBLEMS: Record<string, string> = { missing_from_zip: "The photo was not in the chat export." };

export const timeNote = (flag: string | null) => (flag ? (TIME_NOTES[flag] ?? null) : null);

const shortDate = (at: Date, tz: string) => new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", year: "numeric" }).format(at);

const sentTime = (at: Date, tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(at);

export const checkinLabel = (c: CheckinLink, tz: string) => `Week ${c.week}, ${shortDate(c.receivedAt, tz)}`;

function Tile({ photo, week }: { photo: PhotoSlot; week: number }) {
  const alt = `Week ${week}, pose ${photo.pose}`;
  if (!photo.sha256) {
    return (
      <div className="dash-meal flex aspect-[3/4] flex-col justify-center gap-1">
        <span className="font-semibold">Photo not stored</span>
        <span className="dash-muted text-[13px]">{(photo.problem && PROBLEMS[photo.problem]) ?? photo.problem ?? "No reason was recorded."}</span>
      </div>
    );
  }
  return (
    <a href={photoUrl(photo.sha256, "full")} target="_blank" rel="noopener" aria-label={`${alt}, full size, opens in a new tab`}>
      {/* eslint-disable-next-line @next/next/no-img-element -- coach-only photos come from /app/photos, never through next/image. */}
      <img
        className="block h-auto w-full rounded-[var(--radius-control)]"
        src={photoUrl(photo.sha256, "view")}
        width={photo.viewWidth ?? undefined}
        height={photo.viewHeight ?? undefined}
        loading="lazy"
        alt={alt}
      />
    </a>
  );
}

function Sent({ photo, tz }: { photo: PhotoSlot; tz: string }) {
  const note = timeNote(photo.timeFlag);
  return (
    <>
      <span className="dash-muted text-[13px]">{sentTime(photo.sentAt, tz)}</span>
      {note ? <span className="dash-muted text-[13px]">Time: {note}</span> : null}
    </>
  );
}

/** The check-in's photos in send order, each with its pose number and relabel control. */
export function PhotoGrid({ clientId, checkinId, week, photos, tz, imported }: { clientId: string; checkinId: string; week: number; photos: PhotoSlot[]; tz: string; imported: boolean }) {
  if (photos.length === 0) return <p className="dash-muted m-0">No photos in this check-in.</p>;
  const choices = poseChoices(photos);
  return (
    <>
      <p className="dash-muted m-0 max-w-[60ch] text-[13px]">In send order. A taken pose number swaps the two.</p>
      <ul className="m-0 grid list-none grid-cols-2 gap-4 p-0 sm:grid-cols-3 lg:grid-cols-4">
        {photos.map((p) => (
          <li key={p.id} className="flex min-w-0 flex-col gap-1.5">
            <Tile photo={p} week={week} />
            <PoseSelect clientId={clientId} checkinId={checkinId} messageId={p.id} pose={p.pose} choices={choices} label={`Pose number for the photo sent ${sentTime(p.sentAt, tz)}`} />
            <Sent photo={p} tz={tz} />
            <ReturnToTray clientId={clientId} messageId={p.id} what={`week ${week}, pose ${p.pose}, sent ${sentTime(p.sentAt, tz)}`} removesCheckin={imported && photos.length === 1} />
          </li>
        ))}
      </ul>
    </>
  );
}

function Side({ photo, week, pose, tz }: { photo: PhotoSlot | undefined; week: number; pose: number; tz: string }) {
  if (!photo) {
    return (
      <div className="flex aspect-[3/4] items-center justify-center rounded-[var(--radius-control)] border border-dashed border-[var(--color-border-control)] p-3 text-center">
        <span className="dash-muted text-[13px]">
          No pose {pose} in week {week}
        </span>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Tile photo={photo} week={week} />
      <span className="font-semibold">
        Week {week}, pose {pose}
      </span>
      <Sent photo={photo} tz={tz} />
    </div>
  );
}

/** This check-in beside an earlier one, matched by pose number. */
export function Compare({ path, week, photos, tz, against, againstPhotos, earlier }: { path: string; week: number; photos: PhotoSlot[]; tz: string; against: CheckinLink | null; againstPhotos: PhotoSlot[]; earlier: CheckinLink[] }) {
  if (!against) return <p className="dash-muted m-0">No earlier check-in.</p>;
  const poses = [...new Set([...againstPhotos, ...photos].map((p) => p.pose))].sort((a, b) => a - b);
  return (
    <>
      <Form action={path} scroll={false} className="flex flex-wrap items-end gap-2">
        <label className="flex w-[260px] max-w-full flex-col gap-1">
          <span className="dash-muted text-[13px]">Compare with</span>
          <select key={against.id} className="dash-input" name="compare" defaultValue={against.id}>
            {[...earlier].reverse().map((c) => (
              <option key={c.id} value={c.id}>
                {checkinLabel(c, tz)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="dash-btn dash-btn-ghost">
          Compare
        </button>
      </Form>
      {poses.length === 0 ? (
        <p className="dash-muted m-0">Neither check-in has photos.</p>
      ) : (
        <div className="grid max-w-[720px] grid-cols-2 gap-3">
          {poses.map((pose) => [
            <Side key={`a${pose}`} photo={againstPhotos.find((p) => p.pose === pose)} week={against.week} pose={pose} tz={tz} />,
            <Side key={`b${pose}`} photo={photos.find((p) => p.pose === pose)} week={week} pose={pose} tz={tz} />,
          ])}
        </div>
      )}
    </>
  );
}
