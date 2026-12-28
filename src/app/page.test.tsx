import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Home from "./page";

// The pricing section reads the database (its own test covers it); the home page's tests only need it in place.
vi.mock("@/components/site/PricingSection", () => ({ default: () => <section className="surface-felt price4" id="pricing" /> }));

describe("the home page", () => {
  it("has no apply form and points at the plans", () => {
    const html = renderToStaticMarkup(<Home />);
    expect(html).not.toContain('id="apply"');
    expect(html).not.toContain('href="#apply"');
    expect(html).not.toMatch(/<form/);
    // Nobody applies: people pick a plan and pay, so no button or sentence says "apply" or "application".
    expect(html).not.toMatch(/\bappl(y|ication)\b/i);
    // See plans: in the header, on the first screen, after the process and under the FAQ.
    expect(html.match(/<a class="btn btn-p" href="#pricing">See plans</g)).toHaveLength(4);
    expect(html).toContain('id="how-it-works"');
    expect(html.match(/href="#how-it-works"/g)).toHaveLength(2);
    expect(html).not.toContain("#method");
    expect(html).toContain('aria-label="Example nutrition plan, training day"');
    expect(html).toContain("You sign up");
    expect(html).toContain("<p>Tell me about your goals, food, schedule and health on a form. If I can&#x27;t take you on, you get a full refund.</p>");
    // Pricing has just said it.
    expect(html).not.toContain("Pick a plan and pay");
    expect(html).not.toContain("I read every one myself");
  });
});

describe("the home page's About and FAQ", () => {
  const html = () => renderToStaticMarkup(<Home />);

  it("has the About section, reachable from the header, right after How it works", () => {
    const h = html();
    expect(h).toContain('id="about"');
    expect(h.match(/href="#about"/g)).toHaveLength(1);
    // The headlines' words sit in masks for the motion; their text is still the sentence as written.
    const texts = (tag: string) => [...h.matchAll(new RegExp(`<${tag}[^>]*>(.*?)</${tag}>`, "g"))].map((m) => m[1].replace(/<[^>]+>/g, ""));
    expect(texts("h1")).toEqual(["Hit your goals."]);
    expect(texts("h2")).toContain("Meet the coach");
    expect(texts("h2")).not.toContain("One coach. No assistants.");
    expect(texts("h2")).toContain("Before you sign up.");
    expect(h).toContain("guidance I&#x27;ve received from peers, competitors, and coaches.");
    expect(h).toContain("so you can reach your fitness goals as efficiently and sustainably as possible.");
    // One h1 on the page.
    expect(h.match(/<h1/g)).toHaveLength(1);
    // The first screen says what is on sale, in the coach's words. No text on the page says who is in a
    // photo (the alt texts still do), and the moving banner is gone.
    expect(h).toContain('<p class="offer">1-on-1 online coaching</p>');
    expect(h).toContain('<p class="cred">Training and meals written for you, adjusted as your body responds.</p>');
    expect(h).toContain("<span>FAQ</span>");
    for (const gone of ["Fig. 1", ">02<", ">04<", "<span>About</span>", "<span>Questions</span>", "On stage, second from left", "ph-cap", "Natural Pro Bodybuilder", "Every program is tailored", "Cardio Targets", 'class="tape', "Contest prep and fitness coaching", "I coach natural physique"]) {
      expect(h, gone).not.toContain(gone);
    }
    // Pricing right after the first screen, then How it works, About and the FAQ.
    expect([...h.matchAll(/<section[^>]* id="([^"]+)"/g)].map((m) => m[1])).toEqual(["top", "pricing", "how-it-works", "about", "faq"]);
  });

  it("puts the credit above the bio in one full-width cell, See plans first in the header and the wordmark in the footer", () => {
    const h = html();
    const about = h.slice(h.indexOf('id="about"'), h.indexOf('id="faq"'));
    expect(about).toMatch(/<div class="c s12"><p class="cred">OCB Pro Bodybuilder<\/p><p class="bio sd">/);
    expect(about).not.toMatch(/class="c s[57]"/);
    // See plans comes first; the CSS hides only the .nl text links on phones, so it stays the one that shows.
    const nav = h.match(/<nav class="hd-nav"[^>]*>(.*?)<\/nav>/)?.[1] ?? "";
    const links = [...nav.matchAll(/<a class="([^"]+)" href="([^"]+)">(.*?)<\/a>/g)].map((m) => [m[1], m[2], m[3].replace(/<[^>]+>/g, "")]);
    expect(links).toEqual([
      ["btn btn-p", "#pricing", "See plans"],
      ["nl", "#how-it-works", "How it works"],
      ["nl", "#about", "About"],
      ["nl", "#faq", "FAQ"],
    ]);
    const footer = h.slice(h.indexOf('<footer class="ft sec">'));
    expect(footer).toMatch(/<div class="c s12 ft-logo-c"><img alt="777 Training and Nutrition"[^>]*width="216" height="44"[^>]*class="ft-logo"[^>]*logo-wordmark-on-dark\.svg/);
    expect(h).not.toContain("logo-full-on-dark");
  });

  it("gives every photo alt text, loads the first screen's training photo first and lazy-loads the rest", () => {
    const h = html();
    const img = (src: string) => h.match(new RegExp(`<img[^>]*%2Fabout%2F${src}\\.jpg[^>]*>`))?.[0];
    for (const src of ["stage", "training", "checkin-back", "checkin-side"]) {
      expect(img(src), src).toBeDefined();
      expect(img(src), src).toMatch(/alt="[^"]+"/);
    }
    // The training photo is the largest paint: eager and high priority (not the deprecated priority prop).
    expect(img("training")).toContain('loading="eager"');
    expect(img("training")).toContain('fetchPriority="high"');
    expect(h.match(/<img[^>]*%2Fabout%2Ftraining\.jpg/g)).toHaveLength(1);
    for (const src of ["stage", "checkin-back", "checkin-side"]) {
      for (const tag of h.match(new RegExp(`<img[^>]*%2Fabout%2F${src}\\.jpg[^>]*>`, "g")) ?? []) {
        expect(tag, src).toContain('loading="lazy"');
        expect(tag, src).not.toContain("fetchPriority");
      }
    }
    expect(h).toContain('alt="Maddox in a front double-biceps pose"');
    expect(h).toContain('alt="Maddox on stage at an OCB natural bodybuilding show, second from left"');
    expect(h).toContain('alt="Example check-in photo, back pose"');
    expect(h).toContain('alt="Example check-in photo, side pose"');
  });

  it("asks the five questions in order, as native expandable rows, the first one open", () => {
    const h = html();
    const questions = [...h.matchAll(/<summary>([^<]*)<\/summary>/g)].map((m) => m[1]);
    expect(questions).toEqual([
      "Who do you coach?",
      "Is my plan unique to me?",
      "How do check-ins work?",
      "What if you can&#x27;t take me on?",
      "How do I reach you?",
    ]);
    expect(h).toContain('id="faq"');
    expect(h).toContain("<details open=\"\"><summary>Who do you coach?");
    expect(h).toContain("I don&#x27;t give PED guidance or advice.");
    expect(h).toContain("fully customized to your goals, needs, and preferences.");
    expect(h).toContain("take your progress photos, and fill out a short questionnaire");
    // The waitlist is explained after the checkout form is sent, not here.
    expect(h).not.toMatch(/waitlist|spots are full|spot opens/i);
    expect(h).toContain("They are never posted without your written permission.</p>");
    expect(h).toContain("I&#x27;ll tell you and refund you in full.</p>");
  });

  it("answers How do I reach you? and ends the FAQ with the plans and an Ask a question button, always in view", () => {
    const h = html();
    expect(h).toContain("send me a question or request a free 15-minute call, and I&#x27;ll reply by email. Once you&#x27;re a client, message me on WhatsApp.</p>");
    // After the last question, not inside a closed one.
    const end = h.slice(h.lastIndexOf("</details>"));
    expect(end).toMatch(/<p class="cred">Ready, or still not sure\?<\/p><div class="ctas"><a class="btn btn-p" href="#pricing">See plans<.*?<a class="btn" href="\/ask">Ask a question<\/a>/);
  });
});

describe("the home page's method", () => {
  const html = () => renderToStaticMarkup(<Home />);
  /** The four steps' list (after the phones' row of step names, which is also an ol). */
  const steps = (method: string) => method.slice(method.indexOf('<ol class="bw"'), method.indexOf("</ol>", method.indexOf('<ol class="bw"')));

  it("tells the four steps in order, each with its own example slip, complete without any script", () => {
    const h = html();
    const method = h.slice(h.indexOf('id="how-it-works"'), h.indexOf('id="about"'));
    const words = [...method.matchAll(/<p class="display display-word bw-w">([^<]*)<\/p>/g)].map((m) => m[1]);
    expect(words).toEqual(["Sign up", "Nutrition", "Training", "Adjust"]);
    const headlines = [...method.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1]);
    expect(headlines).toEqual(["You sign up", "No cookie-cutter BS.", "No second-guessing.", "Weekly updates."]);
    expect(method).not.toContain("Nothing left to luck.");
    // One slip per chapter, every one marked as an example.
    const chapters = steps(method);
    expect(chapters.match(/<figure class="obj-s"/g)).toHaveLength(4);
    expect(chapters.match(/>Example</g)).toHaveLength(4);
    const names = [...chapters.matchAll(/<figure class="obj-s" aria-label="([^"]*)"/g)].map((m) => m[1]);
    expect(names).toEqual([
      "Example intake form",
      "Example nutrition plan, training day",
      "Example training plan",
      "Example check-in: week 6",
    ]);
    // The section's heading is its label, so the chapter headlines sit under an h2.
    expect(method).toMatch(/<h2 class="eyebrow">The process<\/h2>/);
  });

  it("prints the final numbers: the day targets, the meal and the meal after the check-in changes", () => {
    const method = html().slice(html().indexOf('id="how-it-works"'), html().indexOf('id="about"'));
    const chapters = steps(method);
    const strips = [...chapters.matchAll(/<p class="o-sv" aria-hidden="true">(.*?)<\/p>/g)].map((m) =>
      [...m[1].matchAll(/<b>([^<]*)<\/b>/g)].map((b) => b[1]),
    );
    // Strips on Nutrition and Adjust only; the targets are the Nutrition slip's Day targets line.
    expect(strips).toEqual([
      ["62", "88", "17", "753"],
      ["59", "59", "12", "582"],
    ]);
    // The strips' digits may count, so screen readers get the final numbers as text.
    const spoken = [...chapters.matchAll(/<div class="o-st">.*?<p class="sr-only">([^<]*)<\/p><\/div>/g)].map((m) => m[1]);
    expect(spoken).toEqual(["62 g protein, 88 g carbs, 17 g fat, 753 kcal", "59 g protein, 59 g carbs, 12 g fat, 582 kcal"]);
    expect(chapters).toContain(
      '<p class="o-tg"><span>Day targets</span><b aria-hidden="true">210 P · 300 C · 70 F · 2,670 kcal</b><span class="sr-only">: 210 g protein, 300 g carbs, 70 g fat, 2,670 kcal</span></p>',
    );
    expect(chapters).toContain('<span class="pcf" aria-hidden="true">P <b>54</b> · C <b>0</b> · F <b>6</b></span>');
    for (const sr of [
      ": 54 g protein, 0 g carbs, 6 g fat",
      ": 7 g protein, 71 g carbs, 1 g fat",
      ": 0 g protein, 0 g carbs, 10 g fat",
      ": 1 g protein, 17 g carbs, 0 g fat",
    ]) {
      expect(method).toContain(sr);
    }
    const pcf = [...chapters.matchAll(/<span class="pcf" aria-hidden="true">P <b>(\d+)<\/b> · C <b>(\d+)<\/b> · F <b>(\d+)<\/b><\/span>/g)].map((m) => m.slice(1));
    expect(pcf).toEqual([
      ["54", "0", "6"],
      ["7", "71", "1"],
      ["0", "0", "10"],
      ["1", "17", "0"],
    ]);
    // The check-in's two changes, in order, one line each.
    const changes = [...chapters.matchAll(/<p class="chg"><span>([^<]*)<\/span>.*?<del><span class="sr-only">was <\/span>(\d+) g<\/del>.*?<ins><span class="sr-only">now <\/span>(\d+) g<\/ins>/g)].map((m) => m.slice(1));
    expect(changes).toEqual([
      ["Meal 2, white rice", "250", "150"],
      ["Meal 2, coconut oil", "10", "5"],
    ]);
  });

  it("lists the training plan on the Training slip, with no strip", () => {
    const method = html().slice(html().indexOf('id="how-it-works"'), html().indexOf('id="about"'));
    const chapters = steps(method);
    const training = chapters.slice(chapters.indexOf('aria-label="Example training plan"'), chapters.indexOf('aria-label="Example check-in'));
    expect(training).toContain("<span>Training</span>");
    const rows = [...training.matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual([
      ["Split", "Upper, lower, push, pull, legs"],
      ["Exercises", "For your weak points"],
      ["Weekly sets", "12 to 16 a muscle"],
      ["Steps", "10,000 a day"],
      ["Cardio", "5 × 25 min, fasted or post-training"],
    ]);
    expect(training).not.toContain("o-st");
    expect(training).not.toContain("stamp");
  });

  it("lists the intake form's answers on the Sign up slip", () => {
    const method = html().slice(html().indexOf('id="how-it-works"'), html().indexOf('id="about"'));
    const chapters = steps(method);
    const intake = chapters.slice(chapters.indexOf('aria-label="Example intake form"'), chapters.indexOf('aria-label="Example nutrition plan'));
    const rows = [...intake.matchAll(/<dt>([^<]*)<\/dt><dd>([^<]*)<\/dd>/g)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual([
      ["Goal", "Fat loss"],
      ["Training", "5 days a week"],
      ["Schedule", "Lifts at 6 am"],
      ["Check-in day", "Monday"],
      ["Dietary restrictions", "Celiac"],
    ]);
  });

  it("keeps the held slip, a moving copy of the four, hidden from screen readers and out of sight without the motion", () => {
    const method = html().slice(html().indexOf('id="how-it-works"'), html().indexOf('id="about"'));
    // Served on Sign up (counted: the meal's numbers are final), so the held CSS has a whole state before any script runs.
    expect(method.match(/<figure class="obj[ "][^>]*>/g)).toEqual(['<figure class="obj counted" data-s="0" aria-hidden="true">']);
    expect(steps(method).match(/<li[^>]*>/g)).toEqual(['<li class="on">', "<li>", "<li>", "<li>"]);
    // Phones, held: the step names in a row, a copy of the big words, so hidden from screen readers.
    expect(method).toMatch(/<ol class="bw-row" aria-hidden="true"><li class="on">Sign up<\/li><li>Nutrition<\/li><li>Training<\/li><li>Adjust<\/li><\/ol>/);
    // It sits after the steps, in its own column (display: none unless held). Sign up has no strip, so the strip is
    // there but off, holding Nutrition's label and final numbers for the motion.
    const held = method.slice(method.indexOf('<div class="st-r">'));
    expect(method.indexOf('<div class="st-r">')).toBeGreaterThan(method.indexOf("</ol>", method.indexOf('<ol class="bw"')));
    // See plans and Ask a question sit just after the section, outside the phone hold.
    expect(method.indexOf('<div class="ctas story-go">')).toBeGreaterThan(method.indexOf("</section>"));
    expect(method.slice(method.indexOf("</section>"))).toMatch(/<a class="btn btn-p" href="#pricing">See plans<.*?<a class="btn" href="\/ask">Ask a question<\/a>/);
    expect(held.match(/class="pl( on)?"/g)).toEqual(['class="pl on"', 'class="pl"', 'class="pl"', 'class="pl"']);
    expect(held).toMatch(/<div class="o-st off"><p class="o-sl">Meal 2 total<\/p><p class="o-sv" aria-hidden="true"><span><b>62<\/b>.*?<b>88<\/b>.*?<b>17<\/b>.*?<b>753<\/b>/);
    expect(held.match(/class="o-st/g)).toHaveLength(1);
    expect(held.match(/class="stamp/g)).toHaveLength(1);
    expect(method).toMatch(/<svg class="bw-ar"[^>]*aria-hidden="true"/);
  });
});
