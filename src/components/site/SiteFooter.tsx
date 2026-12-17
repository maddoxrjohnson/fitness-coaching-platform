import Image from "next/image";
import Link from "next/link";
import { PORTAL_LINK_TEXT, portalLoginUrl } from "@/lib/site/portal";

const link = "underline underline-offset-4 text-[var(--color-link)]";

/** The footer's links: the legal pages, the plan portal (when set) and Instagram. Shared with the home page's footer. */
export function FooterLinks() {
  const portal = portalLoginUrl();
  return (
    <nav className="site-footer-links" aria-label="Footer">
      <Link className={link} href="/privacy">
        Privacy
      </Link>
      <Link className={link} href="/terms">
        Terms
      </Link>
      {portal ? (
        <a className={link} href={portal}>
          {PORTAL_LINK_TEXT}
        </a>
      ) : null}
      <a className={link} href="https://www.instagram.com/tripleseventraining" aria-label="Instagram, @tripleseventraining">
        @tripleseventraining
      </a>
    </nav>
  );
}

/** The public site's footer on every page but home: the wordmark and the links. */
export default function SiteFooter() {
  return (
    <footer className="surface-panel site-footer">
      <div className="site-wrap site-footer-inner">
        <Image src="/brand/logo-wordmark-on-dark.svg" alt="777 Training and Nutrition" width={225} height={44} className="site-logo" />
        <FooterLinks />
      </div>
    </footer>
  );
}
