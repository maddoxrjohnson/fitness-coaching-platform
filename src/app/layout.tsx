import type { Metadata } from "next";
import { Exo_2, Rubik } from "next/font/google";
import { MOTION_GATE } from "@/components/site/motion";
import { isHostedDemo } from "@/lib/demo";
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
  metadataBase: new URL("https://777training.com"),
  title: { default: "777 Training and Nutrition", template: "%s | 777 Training and Nutrition" },
  description: "Bodybuilding and physique coaching, calculated to the gram. Every plan is built and adjusted by me.",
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
              Demo with fictional data. The live site is <a href="https://777training.com">777training.com</a>.
            </p>
          </aside>
        ) : null}
        {children}
      </body>
    </html>
  );
}
