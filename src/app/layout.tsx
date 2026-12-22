import type { Metadata } from "next";
import { Exo_2, Rubik } from "next/font/google";
import SiteAnalytics from "@/components/site/SiteAnalytics";
import { MOTION_GATE } from "@/components/site/motion";
import { isCoachOnly, isDemo, isHostedDemo, isSiteOnly } from "@/lib/demo";
import { SITE_ADDRESS } from "@/lib/site/address";
import { SITE_OPEN_GRAPH } from "@/lib/site/open-graph";
import "./globals.css";

// Headlines: Exo 2 Black Italic only (brand/fonts.md). No other Exo 2 weight or style is used.
const exo2 = Exo_2({
  variable: "--font-exo2",
  weight: ["900"],
  style: ["italic"],
  subsets: ["latin"],
  display: "swap",
});

const rubik = Rubik({
  variable: "--font-rubik",
  weight: ["400", "500", "600", "700"],
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_ADDRESS),
  title: { default: "777 Training and Nutrition", template: "%s | 777 Training and Nutrition" },
  description: "Bodybuilding and physique coaching, calculated to the gram. Every plan is built and adjusted by me.",
  // Title and description still come from each page's own (Next fills og:title and og:description from them); og:url
  // is set on the home page only, as its canonical address, since a page that inherited it would point at the home page.
  openGraph: SITE_OPEN_GRAPH,
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      data-theme="dark"
      data-scroll-behavior="smooth"
      suppressHydrationWarning
      className={`${exo2.variable} ${rubik.variable}`}
    >
      <head>
        {/* Motion is allowed only when this sets html.m before first paint (brand guide, "Motion"); harmless elsewhere,
            as every motion rule is the home page's. It also sets html.ld until load, on every page: links jump rather
            than scroll smoothly until then (motion.ts says why). React leaves both classes alone on hydration
            (suppressHydrationWarning). */}
        <script dangerouslySetInnerHTML={{ __html: MOTION_GATE }} />
      </head>
      <body>
        {isHostedDemo() ? (
          <aside className="demo-banner surface-panel" aria-label="Demo notice">
            <p>
              Demo with fictional data. The live site is <a href={SITE_ADDRESS}>777training.com</a>.
            </p>
          </aside>
        ) : null}
        {children}
        {/* Page-view counts on the public site only (Vercel Production and Preview, so the dev site can be checked), never in
            the coach app, which holds health data, nor in a demo. VERCEL_ENV keeps a local `next start` smoke run off. */}
        {(process.env.VERCEL_ENV === "production" || process.env.VERCEL_ENV === "preview") && isSiteOnly() && !isCoachOnly() && !isDemo() ? (
          <SiteAnalytics />
        ) : null}
      </body>
    </html>
  );
}
