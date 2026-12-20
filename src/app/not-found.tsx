import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import SiteFooter from "@/components/site/SiteFooter";
import { isCoachOnly } from "@/lib/demo";

// No title template here: Next applies the root layout's, as on the other pages. Next adds noindex itself.
export const metadata: Metadata = { title: "Page not found" };

// Every unmatched address, and the coach app's notFound(). The coach copy serves none of the footer's pages, so there it
// is left out; `/` goes to the app there.
export default function NotFound() {
  const coachOnly = isCoachOnly();
  return (
    <>
      <main className="surface-felt sign-in">
        <header className="site-header">
          <Link href="/" aria-label="777 Training and Nutrition, home">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </Link>
        </header>
        <section className="surface-panel sign-in-panel">
          <h1 className="display display-md m-0">Page not found</h1>
          <p className="m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]">
            That page doesn&apos;t exist, or it has moved.
          </p>
          <p className="m-0">
            <Link className="underline underline-offset-4 text-[var(--color-link)]" href="/">
              {coachOnly ? "Back to the app" : "Back to the home page"}
            </Link>
          </p>
        </section>
      </main>
      {coachOnly ? null : <SiteFooter />}
    </>
  );
}
