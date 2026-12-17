import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { Suspense } from "react";
import { connection } from "next/server";
import AskForm from "@/components/ask/AskForm";
import SiteFooter from "@/components/site/SiteFooter";
import { isDemo } from "@/lib/demo";
import { askQuestionAction } from "./actions";

export const metadata: Metadata = {
  title: "Ask a question",
  description: "Ask 777 Training and Nutrition a question about coaching.",
};

const muted = "m-0 text-[length:var(--text-body)] text-[var(--color-text-muted)]";

// Read at request time, as on the checkout page, so the demo note follows the running server's environment.
async function Ask() {
  await connection();
  return <AskForm action={askQuestionAction} demo={isDemo()} />;
}

export default function Page() {
  return (
    <>
      <main className="surface-felt sign-in">
        <header className="site-header">
          <Link href="/" aria-label="777 Training and Nutrition, home">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </Link>
        </header>
        <section className="surface-panel sign-in-panel">
          <h1 className="display display-md m-0">Ask a question</h1>
          <Suspense fallback={<p className={muted}>Loading</p>}>
            <Ask />
          </Suspense>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
