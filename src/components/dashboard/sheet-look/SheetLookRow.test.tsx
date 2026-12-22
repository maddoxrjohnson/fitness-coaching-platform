import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { SheetLookFormState } from "@/app/app/sheet-look-actions";
import type { SheetLookPlan } from "@/lib/sheet-look/steps";

// All data here is made up.

// The action is a stand-in: a static render never calls it. Each of a row's three answers (Check, the copy, Restyle,
// in that order) can be given one to show.
const answers = vi.hoisted(() => ({ list: [] as unknown[], next: 0 }));
vi.mock("@/app/app/sheet-look-actions", () => ({ sheetLookAction: vi.fn() }));
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useActionState: (_action: unknown, initial: unknown) => [answers.list[answers.next++ % 3] ?? initial, () => {}, false] };
});

const { default: SheetLookRow, restyleOpen } = await import("./SheetLookRow");

const IDLE: SheetLookFormState = { status: "idle" };
const report = { tabs: [{ tab: "Dashboard", fills: [{ from: "#FFF2CC", to: "#E8EDE6", count: 4 }], text: [], borders: [], fonts: [], runs: [], conditional: [], charts: [], banding: [], tabColor: [], cellsChanged: 4, absentFontCells: 0 }], defaultFont: { from: "Calibri", to: "Rubik", count: 1 }, absentFontCells: 0, defaultFontNote: "default font Calibri -> Rubik", protectedRanges: [], words: [], otherYellow: [], externalImages: "not needed" as const, logoUpdated: false, logbookLayout: "already" as const };
const plan = (unmapped: string[] = [], requests = 3): SheetLookPlan => ({ report, unmapped, logo: "skipped", requests });
const checked = (unmapped: string[] = [], requests = 3): SheetLookFormState => ({ status: "done", mode: "check", message: "Checked.", outcome: { ok: unmapped.length === 0, message: "Checked.", plan: plan(unmapped, requests) } });

const render = (states: SheetLookFormState[], set = true) => {
  answers.list = states;
  answers.next = 0;
  return renderToStaticMarkup(<SheetLookRow row={{ key: "template", label: "Template", client: false, set }} />);
};
const buttons = (html: string) => [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => ({ text: m[1], disabled: /\bdisabled=""/.test(m[0]) }));

describe("a Plan sheet look row", () => {
  it("offers Check and Try on a copy, with Restyle closed until a clean Check", () => {
    const html = render([]);
    expect(buttons(html)).toEqual([
      { text: "Check", disabled: false },
      { text: "Try on a copy", disabled: false },
      { text: "Restyle", disabled: true },
    ]);
    expect(html).toContain("Restyle opens after a clean Check.");
  });

  it("keeps Restyle closed after a Check that stopped on something unmapped, listing it as an error", () => {
    const html = render([checked(["Dashboard!B4 fill #123456"])]);
    expect(buttons(html).at(-1)).toEqual({ text: "Restyle", disabled: true });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Dashboard!B4 fill #123456");
  });

  it("opens Restyle after a clean Check and shows the plan, the default font and the logo bar", () => {
    const html = render([checked()]);
    expect(buttons(html).at(-1)).toEqual({ text: "Restyle", disabled: false });
    expect(html).toContain("4 cells changed");
    expect(html).toContain("#FFF2CC → #E8EDE6 (4)");
    expect(html).toContain("default font Calibri -&gt; Rubik");
    expect(html).toContain("goes live with the next release");
    // No logo bar, so nothing about pictures from outside Google.
    expect(html).not.toContain("Pictures from outside Google");
  });

  it("says when the file's \"Allow access\" for pictures from outside Google will be, was, or already is on, with the logo bar", () => {
    const afterApply = { requests: 0, unmapped: [], logo: "present" as const, borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } };
    const withLogo = (logo: SheetLookPlan["logo"], externalImages: SheetLookPlan["report"]["externalImages"], applied = false): SheetLookFormState => ({ status: "done", mode: "check", message: "Checked.", outcome: { ok: true, message: "Checked.", plan: { ...plan(), logo, report: { ...report, externalImages } }, ...(applied ? { applied: true, afterApply } : {}) } });
    // A check sends nothing, so it says what the restyle will do.
    const checkOnly = render([withLogo("built", "switched on")]);
    expect(checkOnly).toContain("Logo bar: added to the Dashboard.");
    expect(checkOnly).toContain("Pictures from outside Google: will be switched on for this file with the logo bar (Google’s “Allow access”, so the logo shows; it can’t be switched off again from the sheet).");
    expect(checkOnly).not.toContain("switched on for this file (");
    // Once batches were sent, it says it was done.
    const switched = render([withLogo("built", "switched on", true)]);
    expect(switched).toContain("Pictures from outside Google: switched on for this file (Google’s “Allow access”, so the logo shows; it can’t be switched off again from the sheet).");
    expect(switched).not.toContain("will be switched on");
    const already = render([withLogo("present", "already on")]);
    expect(already).toContain("Pictures from outside Google: already allowed in this file.");
    expect(already).not.toContain("switched on");
  });

  it("lists the protection rules an apply changed, beside the border shapes, and says none when none did", () => {
    const done = (protectionChanges: { count: number; rules: string[] }): SheetLookFormState => ({ status: "done", mode: "restyle", message: "Restyled.", outcome: { ok: protectionChanges.count === 0, message: "Restyled.", plan: plan(), applied: true, afterApply: { requests: 0, unmapped: [], logo: "skipped", borderChanges: { count: 0, cells: [] }, protectionChanges } } });
    const changed = render([done({ count: 1, rules: ["Daily Tracker rule 2"] })]);
    expect(changed).toMatch(/Protection changed:<\/span> 1 rule\b/);
    expect(changed).toContain("Daily Tracker rule 2");
    expect(render([done({ count: 0, rules: [] })])).toMatch(/Protection changed:<\/span> none/);
  });

  it("counts one request left and one cell with a changed border in the singular", () => {
    const done = (count: number): SheetLookFormState => ({ status: "done", mode: "restyle", message: "Restyled.", outcome: { ok: false, message: "Restyled.", plan: plan(), applied: true, afterApply: { requests: count, unmapped: [], logo: "skipped", borderChanges: { count, cells: ["Monday!B4"] }, protectionChanges: { count: 0, rules: [] } } } });
    const one = render([done(1)]);
    expect(one).toContain("1 request left; press Check again");
    expect(one).toMatch(/Border shape changed:<\/span> 1 cell</);
    const two = render([done(2)]);
    expect(two).toContain("2 requests left; press Check again");
    expect(two).toMatch(/Border shape changed:<\/span> 2 cells</);
  });

  it("says what happens to the Logbook's phone layout and to a logo bar with the old picture", () => {
    const afterApply = { requests: 0, unmapped: [], logo: "present" as const, borderChanges: { count: 0, cells: [] }, protectionChanges: { count: 0, rules: [] } };
    const withReport = (over: Partial<SheetLookPlan["report"]>, logo: SheetLookPlan["logo"] = "skipped", done = false): SheetLookFormState => ({ status: "done", mode: "check", message: "Checked.", outcome: { ok: true, message: "Checked.", plan: { ...plan(), logo, report: { ...report, ...over } }, ...(done ? { applied: true, afterApply } : {}) } });
    // A check says what the restyle will do; after an apply, what it did.
    expect(render([withReport({ logbookLayout: "changed" })])).toContain("Logbook: will be laid out for phones (narrower columns, two-line exercise rows).");
    expect(render([withReport({ logbookLayout: "changed" }, "skipped", true)])).toContain("Logbook: laid out for phones (narrower columns, two-line exercise rows).");
    expect(render([withReport({ logbookLayout: "already" })])).toContain("Logbook: already laid out for phones.");
    expect(render([withReport({ logbookLayout: "not planned" })])).not.toContain("Logbook:");
    expect(render([withReport({ logoUpdated: true }, "present")])).toContain("Logo bar: already on the Dashboard; its picture will be set to fit the bar, so it looks sharp.");
    expect(render([withReport({ logoUpdated: true }, "present", true)])).toContain("Logo bar: already on the Dashboard; its picture was set to fit the bar, so it looks sharp.");
    expect(render([withReport({}, "present")])).toContain("Logo bar: already on the Dashboard.");
    // A stopped plan sends nothing, so neither line shows.
    const stopped = (over: Partial<SheetLookPlan["report"]>): SheetLookFormState => ({ status: "done", mode: "check", message: "Stopped.", outcome: { ok: false, message: "Stopped.", plan: { ...plan(), unmapped: ["Dashboard!B4 fill #123456"], logo: "present", report: { ...report, ...over } } } });
    const stoppedHtml = render([stopped({ logbookLayout: "changed", logoUpdated: true })]);
    expect(stoppedHtml).not.toContain("Logbook:");
    expect(stoppedHtml).not.toContain("set to fit the bar");
    expect(stoppedHtml).toContain("Logo bar: already on the Dashboard.");
  });

  it("gives the trial copy's link, to open in a new tab", () => {
    const copy = { name: "LOOK TRIAL COPY (delete me) Template 2026-12-12", url: "https://docs.google.com/spreadsheets/d/copy-1/edit", private: true };
    const html = render([IDLE, { status: "done", mode: "copy", message: "Stopped part-way.", outcome: { ok: false, message: "Stopped part-way.", copy } }]);
    expect(html).toContain('href="https://docs.google.com/spreadsheets/d/copy-1/edit" target="_blank"');
    expect(html).toContain("then trash it yourself");
  });

  it("shows a row with no file as not set, with no buttons", () => {
    const html = render([], false);
    expect(buttons(html)).toEqual([]);
    expect(html).toContain("Not set");
  });

  it("closes Restyle once pressed, until the next Check", () => {
    const check = checked();
    expect(restyleOpen(check, null)).toBe(true);
    expect(restyleOpen(check, check)).toBe(false);
    expect(restyleOpen(checked(), check)).toBe(true);
    expect(restyleOpen(checked(["x"]), null)).toBe(false);
    expect(restyleOpen(IDLE, null)).toBe(false);
  });

  it("closes Restyle when a trial copy made since the Check failed, until the next Check; a passing copy is not needed", () => {
    const check = checked();
    const failedCopy: SheetLookFormState = { status: "done", mode: "copy", message: "1 sheet read failed.", outcome: { ok: false, message: "1 sheet read failed." } };
    const passedCopy: SheetLookFormState = { status: "done", mode: "copy", message: "Restyled.", outcome: { ok: true, message: "Restyled." } };
    expect(restyleOpen(check, null, failedCopy, check)).toBe(false);
    expect(restyleOpen(check, null, { status: "error", mode: "copy", message: "expired" }, check)).toBe(false);
    expect(restyleOpen(check, null, passedCopy, check)).toBe(true);
    // A copy made before this Check no longer counts.
    expect(restyleOpen(checked(), null, failedCopy, check)).toBe(true);
  });

  it("keeps Restyle closed after a Check that found nothing to restyle", () => {
    const html = render([checked([], 0)]);
    expect(buttons(html).at(-1)).toEqual({ text: "Restyle", disabled: true });
    expect(html).toContain("Nothing to restyle.");
  });
});
