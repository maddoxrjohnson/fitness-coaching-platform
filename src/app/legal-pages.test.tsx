import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import SiteFooter from "@/components/site/SiteFooter";
import { PORTAL_LINK_TEXT } from "@/lib/site/portal";
import CheckoutDonePage from "./checkout/done/page";
import PrivacyPage from "./privacy/page";
import TermsPage from "./terms/page";

const PAGES = [
  ["privacy", PrivacyPage, "Privacy Policy"],
  ["terms", TermsPage, "Terms of Service"],
] as const;

const saved = process.env.SITE_CONTACT_EMAIL;
const savedPortal = process.env.STRIPE_PORTAL_LOGIN_URL;
afterEach(() => {
  if (saved === undefined) delete process.env.SITE_CONTACT_EMAIL;
  else process.env.SITE_CONTACT_EMAIL = saved;
  if (savedPortal === undefined) delete process.env.STRIPE_PORTAL_LOGIN_URL;
  else process.env.STRIPE_PORTAL_LOGIN_URL = savedPortal;
});

describe.each(PAGES)("the %s page", (_, Page, title) => {
  it("renders its title, the date, the footer's legal links and the contact email from the environment", () => {
    process.env.SITE_CONTACT_EMAIL = "coach@example.com";
    const html = renderToStaticMarkup(<Page />);
    expect(html).toContain(`>${title}</h1>`);
    expect(html).toMatch(/Last updated \d{1,2} [A-Z][a-z]+ \d{4}/);
    expect(html).toContain('href="/privacy"');
    expect(html).toContain('href="/terms"');
    expect(html).toContain('href="mailto:coach@example.com"');
    expect(html).not.toContain("not set yet");
  });

  it("shows a placeholder, not a broken link, when the contact email is unset or blank", () => {
    for (const value of [undefined, "  "]) {
      if (value === undefined) delete process.env.SITE_CONTACT_EMAIL;
      else process.env.SITE_CONTACT_EMAIL = value;
      const html = renderToStaticMarkup(<Page />);
      expect(html).toContain("the contact email is not set yet");
      expect(html).not.toContain("mailto:");
    }
  });
});

describe("the privacy page", () => {
  it("states the Google API Limited Use commitment with a link to the policy", () => {
    const html = renderToStaticMarkup(<PrivacyPage />);
    expect(html).toContain('href="https://developers.google.com/terms/api-services-user-data-policy"');
    expect(html).toContain("Limited Use requirements");
  });
});

// A fictional portal link.
const PORTAL = "https://billing.stripe.com/p/login/test_placeholder";

describe.each([
  ["the footer", () => <SiteFooter />],
  ["the terms page", () => <TermsPage />],
  ["the checkout done page", () => <CheckoutDonePage />],
])("the plan portal link on %s", (_, render) => {
  it("shows when STRIPE_PORTAL_LOGIN_URL is an https URL", () => {
    process.env.STRIPE_PORTAL_LOGIN_URL = PORTAL;
    const html = renderToStaticMarkup(render());
    expect(html).toContain(`href="${PORTAL}"`);
    expect(html).toContain(PORTAL_LINK_TEXT);
  });

  it("is left out when it is unset, blank or not https", () => {
    for (const value of [undefined, "  ", "http://billing.example.com/login"]) {
      if (value === undefined) delete process.env.STRIPE_PORTAL_LOGIN_URL;
      else process.env.STRIPE_PORTAL_LOGIN_URL = value;
      const html = renderToStaticMarkup(render());
      expect(html).not.toContain(PORTAL_LINK_TEXT);
      expect(html).not.toContain("billing.");
    }
  });
});

describe("the terms page", () => {
  it("names the three terms, both ways to pay, and what renews", () => {
    const html = renderToStaticMarkup(<TermsPage />).replace(/\s+/g, " ");
    expect(html).toContain("Last updated 22 December 2026");
    // Charged when they pay, not when the term starts: a term paid once early starts later.
    expect(html).toContain("1 month, 3 months or 6 months. The price of the whole term is charged at checkout, where you choose one of two ways to pay:");
    expect(html).toContain("Renew automatically: a subscription. At the end of each term it renews for another term of the same length");
    expect(html).toContain("Pay once: one payment for one term. It does not renew, and you are not charged again.");
    expect(html).toContain("Your first term starts on the day your coaching starts, not the day you pay. I choose that day by when your plan can be ready, and I message it to you.");
    expect(html.replace(/\s+/g, " ")).toContain(
      "a plan that renews starts the day you pay, and the days you have left are not added to it. A term paid once is added to the time you have left.",
    );
    expect(html).toContain("Your coaching continues to the end of the term you have paid for, and you will not be charged again.");
  });

  it("still says a plan can be cancelled without the portal link", () => {
    delete process.env.STRIPE_PORTAL_LOGIN_URL;
    expect(renderToStaticMarkup(<TermsPage />)).toContain("You can cancel a plan that renews at any time.");
  });
});

describe("the privacy page's cookies and tracking section", () => {
  it("says the site counts page views with Vercel Web Analytics, with no cookies and no query strings", () => {
    const html = renderToStaticMarkup(<PrivacyPage />);
    expect(html).toContain("The site sets no cookies for visitors.");
    expect(html).toContain("what you typed is kept in that browser tab");
    expect(html).toContain("your answers, health answers included, are kept in that browser tab");
    expect(html).toContain("When you continue to payment, your name, email address, phone number and time zone are kept in that browser tab");
    expect(html).toContain("it counts page views with Vercel Web Analytics, run by the company that hosts the website.");
    expect(html).toContain("(without anything after a \u201c?\u201d)");
    expect(html).toContain("your approximate location (country, region and city)");
    expect(html).toContain("without tying them to your IP address");
    expect(html).toContain("each visit&#x27;s session is discarded after 24 hours");
    expect(html).toContain("does not identify you personally");
    expect(html).not.toContain("There are no analytics");
    expect(html).toContain("Last updated 22 December 2026");
    // The page names the host twice: here and in the providers list (the marketing test below keeps Neon and the exports
    // off it).
    expect(html.match(/Vercel/g)).toHaveLength(2);
    expect(html).toContain("<li>Vercel, for hosting and for counting visits to the site.</li>");
    expect(html).toContain("the alert emails my app sends to my own Gmail.</li>");
    expect(html).toContain("after your intake or a question, that you asked for a call (never the times you gave).");
    expect(html).toContain("My app cannot read my email.");
    expect(html).not.toContain("each week");
  });
});

describe("the pay-first copy", () => {
  it("privacy lists the payment form's details, the intake and the waiver, with no apply form", () => {
    const html = renderToStaticMarkup(<PrivacyPage />);
    expect(html).not.toContain("When you apply");
    expect(html).not.toContain("apply form, your IP address");
    expect(html).toMatch(/When you pay:<\/p><ul><li>Your name and email address.<\/li><li>Your phone number.<\/li><li>Your time zone.<\/li>/);
    expect(html).toContain("the muscle groups you want");
    expect(html).toContain("your preferred weekly check-in day");
    expect(html).toContain("whether you want a video call with me before your plan starts and, if you do, when you are free for it.");
    expect(html).toContain("A health waiver you sign by typing your name (kept with the date and the waiver&#x27;s version).");
    expect(html).toContain("Starting photos (sent on WhatsApp, not through the site)");
    expect(html).toContain("your intake form and signed waiver");
    expect(html).toContain("with any intake form and waiver you sent");
    expect(html).toContain("applications sent through the earlier apply form");
    expect(html).toContain("If you ask a question: your name, email address and question, so I can reply. If you also ask for a free call: that you did, and when you are free for it.");
    expect(html).toContain("I delete questions 12 months after they arrive, or sooner if you ask.");
    expect(html).toMatch(/Right after you pay, on the site:<\/p><ul><li>An intake form:/);
    expect(html).toContain("A health waiver you sign by typing your name");
    expect(html).toContain("I delete them, and any intake form and waiver, after 30 days.");
    expect(html).toContain(
      "When you send the payment form or the question form, your IP address is kept in the site&#x27;s memory for about an hour to limit how many can be sent from one place. It is not stored.",
    );
  });

  it("privacy promises marketing use only with written permission, and the terms point to it", () => {
    const privacy = renderToStaticMarkup(<PrivacyPage />);
    expect(privacy).toContain('<h2 id="marketing">Your photos and results in my marketing</h2>');
    expect(privacy).toContain("only with your express written permission, which I ask for each time");
    expect(privacy).not.toMatch(/chat export|check-in export|Neon/);
    const terms = renderToStaticMarkup(<TermsPage />);
    expect(terms).toContain('href="/privacy#marketing"');
    expect(terms).toContain("only with your express written");
  });

  it("terms say signing up, not applying, and the site asks for the intake after payment", () => {
    const html = renderToStaticMarkup(<TermsPage />);
    expect(html).not.toContain("<h2>Applying</h2>");
    expect(html).toContain("By paying for or using my coaching");
    expect(html).toContain("You must be 18 or over to sign up or be coached.");
    expect(html).toContain("After you pay, the site asks you to complete an intake form");
    expect(html).toContain("You send your starting photos on WhatsApp.");
    expect(html).toContain("If you pay and I decide not to take you on, I will refund your payment in full.");
  });
});

/** Every text file under src/, walked from the repo root. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(tsx?|m?js|css|json|md|txt|svg|html)$/.test(name) ? [path] : [];
  });
}

describe("source files", () => {
  it("hold no real email address; the contact email comes from SITE_CONTACT_EMAIL", () => {
    // Fake addresses on the reserved example domains are fine, plus the fixed fakes other tests use: two malformed ones
    // the validator rejects and the Drive inbox test's service account.
    const FIXTURES = ["b@c.com", "a@c..com", "app@example-project.iam.gserviceaccount.com"];
    const fake = (address: string) => /@example\.(com|org|net)$/i.test(address) || FIXTURES.includes(address);
    const found = sourceFiles(join(process.cwd(), "src")).flatMap((file) =>
      [...readFileSync(file, "utf8").matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)]
        .map((m) => m[0])
        .filter((address) => !fake(address))
        .map((address) => `${file}: ${address}`),
    );
    expect(found).toEqual([]);
  });
});
