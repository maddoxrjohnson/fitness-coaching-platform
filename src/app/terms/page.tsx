import type { Metadata } from "next";
import Link from "next/link";
import LegalPage, { ContactEmail } from "@/components/site/LegalPage";
import { PORTAL_LINK_TEXT, portalLoginUrl } from "@/lib/site/portal";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "The terms for coaching with 777 Training and Nutrition: payment, cancelling, refunds, health and safety.",
};

export default function TermsPage() {
  // Read at build, like the contact email: the page is prerendered.
  const portal = portalLoginUrl();
  return (
    <LegalPage title="Terms of Service" updated="22 December 2026">
      <h2>Who these terms are with</h2>
      <p>
        These terms are an agreement between you and me, Maddox Johnson, a sole proprietor in Virginia, USA, doing business as
        777 Training and Nutrition. By paying for or using my coaching, you agree to them. My{" "}
        <Link href="/privacy">Privacy Policy</Link> explains how I handle your data.
      </p>

      <h2>Who can be coached</h2>
      <p>You must be 18 or over to sign up or be coached.</p>

      <h2>The service</h2>
      <p>
        I offer online bodybuilding and physique coaching. I build your nutrition targets, meals, training and cardio by hand,
        and I adjust them as often as weekly, based on your check-ins. You get a private Google Sheets workbook to log your weight and
        training, and you check in with photos and a short questionnaire on WhatsApp. I read every check-in and decide every
        change myself.
      </p>

      <h2>Plans and payment</h2>
      <p>
        Payments are made through Stripe. Current prices are shown on the site. You pay for coaching one term at a time: 1
        month, 3 months or 6 months. The price of the whole term is charged at checkout, where you choose one of two ways to
        pay:
      </p>
      <ul>
        <li>
          Renew automatically: a subscription. At the end of each term it renews for another term of the same length and
          charges the price of the whole term again, until you cancel.
        </li>
        <li>Pay once: one payment for one term. It does not renew, and you are not charged again.</li>
      </ul>
      <p>
        Your first term starts on the day your coaching starts, not the day you pay. I choose that day by when your plan can
        be ready, and I message it to you.
      </p>
      <p>
        If you pay again while you still have time left, a plan that renews starts the day you pay, and the days you have
        left are not added to it. A term paid once is added to the time you have left.
      </p>
      <p>Promo codes may apply to some offers.</p>
      <p>
        If you pay and I decide not to take you on, I will refund your payment in full.
      </p>
      <p>
        After you pay, the site asks you to complete an intake form with health questions and to sign a health waiver. You
        send your starting photos on WhatsApp.
      </p>

      <h2>Cancelling and refunds</h2>
      {portal ? (
        <p>
          You can cancel a plan that renews online at any time, through <a href={portal}>{PORTAL_LINK_TEXT}</a>. Your coaching
          continues to the end of the term you have paid for, and you will not be charged again.
        </p>
      ) : (
        <p>
          You can cancel a plan that renews at any time. Your coaching continues to the end of the term you have paid for, and
          you will not be charged again.
        </p>
      )}
      <p>If you paid once, there is nothing to cancel: coaching ends with the term unless you pay for another.</p>
      <p>Apart from the cases in these terms, refunds are at my discretion.</p>

      <h2>Price changes</h2>
      <p>
        A price change never affects a period you have already paid for. If the price of your plan changes, I will tell you
        before your next renewal.
      </p>

      <h2>Not medical advice</h2>
      <p>
        I am a coach. I am not a doctor or a registered dietitian. My coaching is not medical advice and is not a treatment for
        any medical condition. See a doctor before you start any diet or training program, and talk to a doctor if you have a
        health condition, take medication, are pregnant or have an injury.
      </p>

      <h2>Your part</h2>
      <ul>
        <li>Give me honest, complete and current information, including about your health, and tell me when something changes.</li>
        <li>Train safely: use proper form, warm up, and stop and get medical help if you feel pain, dizziness or anything unusual.</li>
        <li>You decide what you do with my advice, and you are responsible for following it safely.</li>
      </ul>

      <h2>Risk</h2>
      <p>
        Training, dieting and cardio carry risks, including injury and illness. You take part voluntarily and accept those
        risks.
      </p>

      <h2>Results</h2>
      <p>
        Results depend on many things outside my control, including how closely you follow the plan, your sleep, your health and
        your genetics. I do not guarantee any result.
      </p>

      <h2>Your plan is for you</h2>
      <p>
        Your plan, workbook and anything I write for you are for your personal use only. Do not sell, share or republish them.
      </p>

      <h2>Your photos and results</h2>
      <p>
        I use your photos, results or other data in promotional or marketing material only with your express written
        permission, as my <Link href="/privacy#marketing">Privacy Policy</Link> explains.
      </p>

      <h2>Ending coaching</h2>
      <p>
        I may end coaching at any time, for example if these terms are broken or if I believe coaching is no longer right or
        safe for you. If you have paid for months you have not used, I may refund them at my discretion.
      </p>

      <h2>Limitation of liability</h2>
      <p>
        To the fullest extent the law allows, I am not liable for any indirect, incidental or consequential loss, or for any
        injury, illness or other harm that comes from following or not following my coaching. My total liability to you for any
        claim is limited to the amount you paid me in the three months before the claim.
      </p>

      <h2>Governing law</h2>
      <p>These terms are governed by the laws of the Commonwealth of Virginia, USA.</p>

      <h2>Changes to these terms</h2>
      <p>
        I may update these terms. When I do, I will change the &ldquo;Last updated&rdquo; date at the top. Changes do not affect a
        period you have already paid for.
      </p>

      <h2>Contact</h2>
      <p>
        Questions about these terms? Email me at <ContactEmail />.
      </p>
    </LegalPage>
  );
}
