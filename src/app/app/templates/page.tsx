import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { listTemplates } from "@/lib/checkins/questionnaire-store";

async function Templates() {
  await connection();
  await requireCoach();
  const templates = await listTemplates(await getDb());
  return (
    <div className="dash-panel flex flex-col gap-4 p-5">
      <p className="dash-muted m-0 max-w-[60ch]">
        The question lines of your check-in message. Pick a client&apos;s template in their Check-in settings.
      </p>
      {templates.length === 0 ? (
        <p className="dash-muted m-0 text-[14px]">There are no templates yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {templates.map((t) => (
            <li key={t.id} className="text-[14px]">
              <Link href={`/app/templates/${t.id}`}>{t.name}</Link>{" "}
              <span className="dash-muted">
                version {t.version}, {t.questionCount} question{t.questionCount === 1 ? "" : "s"}
              </span>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Link href="/app/templates/new" className="dash-btn dash-btn-primary">
          New template
        </Link>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <Link href="/app" className="dash-muted">
          Back to clients
        </Link>
        <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Check-in templates</h1>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <Templates />
        </Suspense>
      </section>
    </div>
  );
}
