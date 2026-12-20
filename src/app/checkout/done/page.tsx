import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import SiteFooter from "@/components/site/SiteFooter";
import { PORTAL_LINK_TEXT, portalLoginUrl } from "@/lib/site/portal";

export const metadata: Metadata = {
  title: "Thank you",
  description: "Thanks for paying for coaching with 777 Training and Nutrition.",
  robots: { index: false, follow: false },
};

// Static: it reads nothing but the portal link, set at build. Only the Stripe webhook records a payment, so this page cannot be used to claim one.
export default function Page() {
  const portal = portalLoginUrl();
  return (
    <>
      <main className="surface-felt sign-in">
        <header className="site-header">
          <Link href="/" aria-label="777 Training and Nutrition, home">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </Link>
        </header>
        <section className="surface-panel sign-in-panel">
          <h1 className="display display-md m-0">Thank you</h1>
          <p className="m-0 text-[length:var(--text-body-lg)] text-[var(--color-text-muted)]">
            Once your payment has gone through, I&apos;ll message you on WhatsApp to get started. A bank payment can
            take a few business days to confirm.
          </p>
          {portal ? (
            <p className="m-0">
              On a monthly plan, you can update how you pay or cancel at any time:{" "}
              <a className="underline underline-offset-4 text-[var(--color-link)]" href={portal}>
                {PORTAL_LINK_TEXT}
              </a>
              .
            </p>
          ) : null}
          <p className="m-0">
            <Link className="underline underline-offset-4 text-[var(--color-link)]" href="/">
              Back to the home page
            </Link>
          </p>
        </section>
      </main>
      <SiteFooter />
    </>
  );
}
