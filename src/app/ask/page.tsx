import type { Metadata } from "next";
import { Suspense } from "react";
import { connection } from "next/server";
import AskForm from "@/components/ask/AskForm";
import FormLoading from "@/components/site/FormLoading";
import PanelPage from "@/components/site/PanelPage";
import { isDemo } from "@/lib/demo";
import { firstParam } from "@/lib/site/first-param";
import { askQuestionAction } from "./actions";

export const metadata: Metadata = {
  title: "Ask a question",
  description: "Ask 777 Training and Nutrition a question about coaching, or request a free call.",
};

// Read at request time, as on the checkout page, so the demo note follows the running server's environment. ?call=1
// (the pricing section's link) opens it as a free call request, with the call box ticked; the box can be ticked or
// unticked either way.
async function Ask({ searchParams }: { searchParams: PageProps<"/ask">["searchParams"] }) {
  const sp = await searchParams;
  await connection();
  const call = firstParam(sp.call) === "1";
  return (
    <>
      <h1 className="display display-md m-0">{call ? "Request a free call" : "Ask a question"}</h1>
      {call ? (
        <p className="m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]">
          Tell me your goal and when you&apos;re free. I&apos;ll reply by email to set up a 15-minute video call.
        </p>
      ) : null}
      <AskForm action={askQuestionAction} demo={isDemo()} call={call} />
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/ask">) {
  return (
    <PanelPage>
      <Suspense fallback={<FormLoading />}>
        <Ask searchParams={searchParams} />
      </Suspense>
    </PanelPage>
  );
}
