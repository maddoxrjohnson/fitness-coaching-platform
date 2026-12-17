import Image from "next/image";
import Link from "next/link";
import { CONTACT_EMAIL_MISSING, contactEmail } from "@/lib/site/contact";
import SiteFooter from "./SiteFooter";

/** The contact email as a mail link, or a plain note while SITE_CONTACT_EMAIL is unset. */
export function ContactEmail() {
  const email = contactEmail();
  if (!email) return <em>({CONTACT_EMAIL_MISSING})</em>;
  return <a href={`mailto:${email}`}>{email}</a>;
}

/** A long-form page on the public site (privacy, terms): the header logo home, the text at a readable width, the footer. */
export default function LegalPage({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <>
      <main className="surface-felt legal-page">
        <header className="site-header">
          <Link href="/" aria-label="777 Training and Nutrition, home">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={225} height={44} className="site-logo" loading="eager" />
          </Link>
        </header>
        <article className="legal">
          <h1 className="display display-lg m-0">{title}</h1>
          <p className="legal-updated">Last updated {updated}</p>
          {children}
        </article>
      </main>
      <SiteFooter />
    </>
  );
}
