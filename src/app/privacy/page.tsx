import type { Metadata } from "next";
import LegalPage, { ContactEmail } from "@/components/site/LegalPage";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "What 777 Training and Nutrition collects, why, who helps run it, how long it is kept and how to have it deleted.",
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="22 December 2026">
      <h2>Who I am</h2>
      <p>
        I am Maddox Johnson, a sole proprietor in Virginia, USA, doing business as 777 Training and Nutrition. I run this site
        and the coaching myself. In this policy, &ldquo;I&rdquo; and &ldquo;me&rdquo; mean me, and &ldquo;you&rdquo; means
        anyone who visits the site, signs up or is coached by me.
      </p>
      <p>
        If you have a question about your data, email me at <ContactEmail />.
      </p>

      <h2>What the service is</h2>
      <p>
        I offer online bodybuilding and physique coaching. I build your nutrition targets, meals, training and cardio by hand,
        and I adjust them as often as weekly, based on your check-ins. You get a private Google Sheets workbook where you log your weight
        and training. No AI or automated system makes any coaching decision. I read your information and I decide.
      </p>
      <p>
        I never send coaching messages or plan changes automatically. Payment receipts and renewal emails come from Stripe.
      </p>

      <h2>What I collect</h2>
      <p>When you pay:</p>
      <ul>
        <li>Your name and email address.</li>
        <li>Your phone number.</li>
        <li>Your time zone.</li>
        <li>
          Payments are handled by Stripe. Stripe tells me who paid, the plan, the amount and the payment status. I never see
          your full card number.
        </li>
      </ul>
      <p>Right after you pay, on the site:</p>
      <ul>
        <li>
          An intake form: your training history and schedule, your goal, your date of birth, your height and weight, how many meals a day you
          prefer, your favorite protein, carb and fat sources and fruits, which days you prefer to train and to rest, and
          any food allergies, pre-existing conditions or other health matters you tell me about, the muscle groups you want
          to prioritize, your preferred weekly check-in day, whether you want a video call with me before your plan starts
          and, if you do, when you are free for it.
        </li>
        <li>A health waiver you sign by typing your name (kept with the date and the waiver&apos;s version).</li>
      </ul>
      <p>When you are coached:</p>
      <ul>
        <li>Starting photos (sent on WhatsApp, not through the site) and progress photos.</li>
        <li>Body weight and body measurements.</li>
        <li>Your training logs.</li>
        <li>Your weekly check-ins: photos and your answers to a short questionnaire.</li>
        <li>The plan I write for you and every change I make to it.</li>
        <li>The messages we exchange on WhatsApp.</li>
      </ul>
      <p>
        If my spots are full when you apply: the same details from the payment form and the intake form and waiver, kept as
        your waitlist entry so I can offer you a spot. No payment is taken.
      </p>
      <p>
        If you ask a question: your name, email address and question, so I can reply. If you also ask for a free call: that
        you did, and when you are free for it.
      </p>
      <p>
        I also keep my own notes about applicants and clients, such as why I made a plan change or what we discussed.
      </p>
      <p>
        Some of this is health information. I treat it as sensitive, use it only to coach you, and keep it private.
      </p>

      <h2>How I use it</h2>
      <ul>
        <li>To read your intake form and decide, myself, whether we are a good fit.</li>
        <li>To build your plan, read your check-ins and adjust your plan as often as weekly.</li>
        <li>To take payment and keep the records the law requires.</li>
        <li>To reply when you contact me.</li>
        <li>
          In my promotional or marketing material, only with your express written permission (see{" "}
          <a href="#marketing">Your photos and results in my marketing</a>).
        </li>
      </ul>
      <p>
        I do not sell your personal data. I do not share it for advertising. There are no ads on this site.
      </p>

      <h2 id="marketing">Your photos and results in my marketing</h2>
      <p>
        I use your photos, measurements, results or words in promotional or marketing material, such as my website or social
        media, only with your express written permission, which I ask for each time. A message on WhatsApp or an email counts.
        You can tell me whether your face or name may be shown. You can withdraw your permission at any time, and I will then
        take the material down from my own website and social accounts. I cannot recall copies that others have already shared.
      </p>

      <h2>How check-ins work</h2>
      <p>
        You send your check-in photos and answers to me on WhatsApp. I use them to adjust your plan and gauge your progress.
      </p>
      <p>
        Your workbook is a Google Sheets file owned by my Google account and shared with you.
      </p>

      <h2>Cookies and tracking</h2>
      <p>
        The site sets no cookies for visitors. To see how many people visit and which pages they read, it counts page views
        with Vercel Web Analytics, run by the company that hosts the website. It does not identify you
        personally: it records the page&apos;s address (without anything after a &ldquo;?&rdquo;), the site that linked you
        here, your approximate location (country, region and city), and your browser, operating system and device type,
        without tying them to your IP address. Visits are told apart by a code worked out from your request, and each
        visit&apos;s session is discarded after 24 hours. There are no tracking pixels and no advertising tools. The fonts
        are served from this site, not loaded from a font service.
      </p>
      <p>
        If the payment or question form cannot be sent and asks you to reload, what you typed is kept in that browser tab so
        you do not have to type it again. It stays on your device and is removed once the form has loaded again.
      </p>
      <p>
        When you continue to payment, your name, email address, phone number and time zone are kept in that browser tab in the
        same way, so going back from Stripe&apos;s page does not lose them. They are removed when the payment form or the
        intake form opens, or when you close the tab, though some browsers bring them back if you reopen it.
      </p>
      <p>
        While you fill in the intake form, your answers, health answers included, are kept in that browser tab so a reload
        does not lose them. This copy stays on your device and is removed from the tab when you send the form. If you never
        send it, it goes when you close the tab, though some browsers bring it back if you reopen it. Your waiver agreement
        and signature are not kept there.
      </p>
      <p>
        When you send the payment form or the question form, your IP address is kept in the site&apos;s memory for about an
        hour to limit how many can be sent from one place. It is not stored. The company that hosts the website also sees IP addresses
        as part of serving the site.
      </p>

      <h2>Who helps me run the service</h2>
      <p>These providers handle data only as needed to run the service:</p>
      <ul>
        <li>Stripe, for payments.</li>
        <li>Vercel, for hosting and for counting visits to the site.</li>
        <li>Google, for Google Drive, Google Sheets and the alert emails my app sends to my own Gmail.</li>
        <li>WhatsApp (Meta), for the messages and check-ins you choose to send me there.</li>
      </ul>
      <p>
        Each provider has its own privacy policy. WhatsApp is a messaging service you choose to use, and Meta handles your
        messages under its own terms.
      </p>
      <p>
        I share your information only to run the service, with your permission, or if the law requires it.
      </p>

      <h2>Google user data</h2>
      <p>
        My app signs in only to my own Google account. It uses Google Drive, Google Sheets and Gmail access to:
      </p>
      <ul>
        <li>Create and update client workbooks.</li>
        <li>Read client workbooks, including the daily tracker, the training log and the dashboard details.</li>
        <li>Read, move and delete coaching files in my own Drive.</li>
        <li>
          Send alert emails from my own Gmail to myself, for example when a check-in is overdue or someone pays. They can
          include your name and, after your intake or a question, that you asked for a call (never the times you gave). My app
          cannot read my email.
        </li>
      </ul>
      <p>
        It does not sign in to your Google account and does not read your Drive.
      </p>
      <p>
        The use of information received from Google APIs adheres to the{" "}
        <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>,
        including the Limited Use requirements. Information from Google APIs is used only to provide the coaching service. It is
        not used for advertising, it is not sold, and it is not used to train AI models. It is transferred to others only as
        needed to provide the service or as required by law.
      </p>

      <h2>Photos</h2>
      <p>
        Your photos are stored privately. They also remain in our WhatsApp chat.
      </p>

      <h2>How long I keep it</h2>
      <ul>
        <li>
          I delete your coaching data (photos, measurements, health answers, your intake form and signed waiver, check-ins,
          plans and my notes) 12 months after your coaching ends, or sooner if you ask.
        </li>
        <li>I delete applications sent through the earlier apply form that do not lead to coaching within 12 months.</li>
        <li>I delete questions 12 months after they arrive, or sooner if you ask.</li>
        <li>
          I delete waitlist entries 12 months after they arrive if they don&apos;t lead to coaching, or sooner if you ask. I
          delete an unfinished one within 2 days.
        </li>
        <li>
          I delete the details you typed on the payment form within 2 days if you do not finish paying. If a bank payment
          fails, I delete them when Stripe tells me, with any intake form and waiver you sent (and cancel the plan it would
          have started). If a bank payment is
          never confirmed, I delete them, and any intake form and waiver, after 30 days.
        </li>
        <li>I keep payment records for as long as tax law requires.</li>
      </ul>

      <h2>Your choices</h2>
      <p>
        You can ask to see, correct, export or delete your data. Email me at <ContactEmail /> and I will reply within 30 days.
        If I must keep something, such as a payment record for tax, I will tell you what and why.
      </p>

      <h2>Security</h2>
      <p>
        The site uses encrypted connections, and only I have access to your coaching data. No system is perfectly secure, so I
        cannot promise absolute security, but I work to keep your data safe.
      </p>

      <h2>Age</h2>
      <p>
        Coaching is for adults 18 and over. I do not knowingly collect data from anyone under 18. If I learn I have, I delete
        it.
      </p>

      <h2>Changes to this policy</h2>
      <p>
        If I change this policy, I will update it here and change the &ldquo;Last updated&rdquo; date at the top. If a change is
        significant and you are a client, I will tell you directly.
      </p>

      <h2>Contact</h2>
      <p>
        Maddox Johnson, 777 Training and Nutrition, Virginia, USA. Email: <ContactEmail />.
      </p>
    </LegalPage>
  );
}
