"use client";

import Link from "next/link";
import { useActionState } from "react";
import { type SettingsFormState, dismissReviewItemAction } from "@/app/app/checkin-actions";
import type { CheckinIssue, ClientReview, ExportIssue } from "@/lib/checkins/needs-review";
import NeedsReviewBadge from "./NeedsReviewBadge";

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function summary(c: CheckinIssue): string {
  return [
    c.flaggedAnswers > 0 ? count(c.flaggedAnswers, "flagged answer") : "",
    c.photosNotStored > 0 ? count(c.photosNotStored, "photo not stored", "photos not stored") : "",
    c.uncertainTimes > 0 ? count(c.uncertainTimes, "uncertain time") : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function ExportItem({ clientId, item }: { clientId: string; item: ExportIssue }) {
  const [state, formAction, pending] = useActionState(dismissReviewItemAction, { status: "idle" } as SettingsFormState);
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span className="min-w-0 max-w-[60ch] [overflow-wrap:anywhere]">{item.text}</span>
      <form action={formAction}>
        <input type="hidden" name="clientId" value={clientId} />
        <input type="hidden" name="key" value={item.key} />
        <button type="submit" className="dash-btn dash-btn-ghost" disabled={pending}>
          Got it
        </button>
      </form>
      {state.status === "error" ? (
        <p role="alert" className="dash-err m-0 basis-full">
          {state.message}
        </p>
      ) : null}
    </li>
  );
}

/** Everything uncertain about this client, each line pointing at where it gets settled. */
export default function NeedsReview({ clientId, review }: { clientId: string; review: ClientReview }) {
  return (
    <section aria-label="Needs review" className="flex flex-col gap-2">
      <div>
        <NeedsReviewBadge count={review.total} />
      </div>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {review.held > 0 ? (
          <li>
            <a href="#holding-tray">{count(review.held, "message")} in the holding tray</a>
          </li>
        ) : null}
        {review.checkins.map((c) => (
          <li key={c.checkinId}>
            <Link href={`/app/clients/${clientId}/checkins/${c.checkinId}`}>
              Week {c.week}: {summary(c)}
            </Link>
          </li>
        ))}
        {review.exports.map((i) => (
          <ExportItem key={i.key} clientId={clientId} item={i} />
        ))}
      </ul>
    </section>
  );
}
