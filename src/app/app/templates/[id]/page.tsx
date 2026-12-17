import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import TemplateEditor from "@/components/dashboard/checkins/TemplateEditor";
import { getDb } from "@/db/client";
import { requireCoach } from "@/lib/auth";
import { getLatestVersion } from "@/lib/checkins/questionnaire-store";
import { isDemo } from "@/lib/demo";

type Props = { params: Promise<{ id: string }>; searchParams: Promise<{ saved?: string }> };

async function Editor({ params, searchParams }: Props) {
  await connection();
  await requireCoach();
  const { id } = await params;
  const { saved } = await searchParams;
  const template = id === "new" ? null : await getLatestVersion(await getDb(), id);
  if (id !== "new" && !template) notFound();

  return (
    <div className="dash-panel flex flex-col gap-4 p-5">
      <p className="dash-muted m-0 max-w-[60ch]">
        Past check-ins keep their version. To change a question&apos;s answer type or range, remove it and add a new one.
      </p>
      {isDemo() ? <p className="dash-muted m-0 text-[13px]">The shared demo shows this page but cannot save templates.</p> : null}
      {template && saved === String(template.version) ? (
        <p role="status" className="dash-muted m-0 text-[13px]">
          Saved as version {template.version}.
        </p>
      ) : null}
      {/* A new version remounts the form, so questions that were new take the keys the server gave them. */}
      <TemplateEditor
        key={template ? `${template.templateId}-${template.version}` : "new"}
        templateId={template?.templateId ?? null}
        name={template?.name ?? ""}
        fields={template?.fields ?? []}
        version={template?.version ?? null}
      />
    </div>
  );
}

export default function Page(props: Props) {
  return (
    <div className="dash-shell">
      <section className="dash-main">
        <Link href="/app/templates" className="dash-muted">
          Back to templates
        </Link>
        <h1 className="dash-display m-0 text-[34px] leading-[1.05]">Check-in template</h1>
        <Suspense fallback={<p className="dash-muted m-0">Loading</p>}>
          <Editor {...props} />
        </Suspense>
      </section>
    </div>
  );
}
