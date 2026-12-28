import type { Metadata } from "next";
import Image from "next/image";
import Arrow from "@/components/site/Arrow";
import FaqSection from "@/components/site/FaqSection";
import HidingHeader from "@/components/site/HidingHeader";
import MethodSection from "@/components/site/MethodSection";
import PricingSection from "@/components/site/PricingSection";
import Reveal from "@/components/site/Reveal";
import { FooterLinks } from "@/components/site/SiteFooter";
import SmoothScroll from "@/components/site/SmoothScroll";
import StableViewport from "@/components/site/StableViewport";
import Tick from "@/components/site/Tick";
import Words from "@/components/site/Words";
import { SITE_OPEN_GRAPH } from "@/lib/site/open-graph";

// Title and description are the layout's. Shared links arrive with the platforms' own query parameters, so the one address
// is named for search engines and link previews. A page's openGraph replaces the layout's whole, so it is repeated here.
export const metadata: Metadata = { alternates: { canonical: "/" }, openGraph: { ...SITE_OPEN_GRAPH, url: "/" } };

const FACTS = ["Weekly check-ins", "Plans adjusted by hand", "Direct line on WhatsApp"];

/** The coach's bio, in his own words. */
const BIO =
  "My name is Maddox, and I've been on my own physique journey for over 5 years. I've competed in bodybuilding since I was 17, earned my natural pro card at 19, and worked as a personal trainer and a nutrition educator. Through the years, my progress has been accelerated by the guidance I've received from peers, competitors, and coaches. I aim to give you that same guidance, so you can reach your fitness goals as efficiently and sustainably as possible.";

export default function Home() {
  return (
    <div className="home surface-panel">
      <SmoothScroll />
      <StableViewport />
      <HidingHeader>
        <div className="wrap hd-in">
          <a href="#top" aria-label="777 Training and Nutrition, top of page">
            <Image src="/brand/logo-wordmark-on-dark.svg" alt="" width={216} height={44} className="site-logo" loading="eager" />
          </a>
          <nav className="hd-nav" aria-label="Main">
            <a className="btn btn-p" href="#pricing">
              See plans
              <Arrow />
            </a>
            <a className="nl" href="#how-it-works">
              How it works
            </a>
            <a className="nl" href="#about">
              About
            </a>
            <a className="nl" href="#faq">
              FAQ
            </a>
          </nav>
        </div>
      </HidingHeader>

      <main>
        <section className="hero" id="top">
          <div className="wrap">
            <div className="g">
              <div className="c s12 cin hero-cin">
                <Image
                  src="/about/training.jpg"
                  alt="Maddox in a front double-biceps pose"
                  width={1206}
                  height={2113}
                  sizes="(max-width: 900px) 100vw, (max-width: 1320px) 58vw, 760px"
                  quality={90}
                  loading="eager"
                  fetchPriority="high"
                  className="cimg"
                />
                <div className="cin-in">
                  <h1 className="display display-hero">
                    <Words text="Hit your goals." />
                  </h1>
                  <p className="offer">1-on-1 online coaching</p>
                </div>
              </div>
              <div className="c s12 hero-go">
                <p className="cred">Training and meals written for you, adjusted as your body responds.</p>
                <div className="ctas">
                  <a className="btn btn-p" href="#pricing">
                    See plans
                    <Arrow />
                  </a>
                  <a className="btn" href="#how-it-works">
                    How it works
                  </a>
                </div>
              </div>
              <ul className="contents" role="list">
                {FACTS.map((f) => (
                  <li key={f} className="c s4 fact">
                    <Tick />
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>

        {/* First after the hero: most visitors already know the coach, and come for what they get and what it costs. */}
        <PricingSection />

        <MethodSection />
        {/* The way on from the process; outside the hold, so phones keep it. */}
        <div className="wrap">
          <div className="ctas story-go">
            <a className="btn btn-p" href="#pricing">
              See plans
              <Arrow />
            </a>
            <a className="btn" href="/ask">
              Ask a question
            </a>
          </div>
        </div>

        <section className="sec" id="about">
          <Reveal className="wrap">
            <div className="ln-x" />
            <div className="g">
              <div className="c s12 cin about-cin">
                <Image
                  src="/about/stage.jpg"
                  alt="Maddox on stage at an OCB natural bodybuilding show, second from left"
                  width={2400}
                  height={1600}
                  sizes="(max-width: 1320px) 90vw, 1190px"
                  className="cimg"
                />
                <div className="cin-in">
                  <h2 className="display display-section sd-w">
                    <Words text="Meet the coach" />
                  </h2>
                </div>
              </div>
              <div className="c s12">
                <p className="cred">OCB Pro Bodybuilder</p>
                <p className="bio sd">{BIO}</p>
              </div>
            </div>
          </Reveal>
        </section>

        <FaqSection />
      </main>

      <footer className="ft sec">
        <div className="wrap">
          <div className="g">
            <div className="c s12 ft-logo-c">
              <Image src="/brand/logo-wordmark-on-dark.svg" alt="777 Training and Nutrition" width={216} height={44} className="ft-logo" />
            </div>
            <div className="c s12">
              <FooterLinks />
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
