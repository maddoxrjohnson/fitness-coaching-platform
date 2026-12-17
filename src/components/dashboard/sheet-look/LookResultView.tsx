import type { RestyleChange, RestyleReport, RestyleTabReport } from "@/lib/sheets/restyle";
import type { SheetLookOutcome } from "@/lib/sheet-look/steps";

const SHOW = 20;

/** The report's kinds of change, in the order shown. */
const KINDS: { key: keyof Pick<RestyleTabReport, "fills" | "text" | "borders" | "fonts" | "runs" | "conditional" | "charts" | "banding" | "tabColor">; label: string }[] = [
  { key: "fills", label: "Fills" },
  { key: "text", label: "Text colours" },
  { key: "borders", label: "Borders" },
  { key: "fonts", label: "Fonts" },
  { key: "runs", label: "Text runs" },
  { key: "conditional", label: "Conditional colours" },
  { key: "charts", label: "Charts" },
  { key: "banding", label: "Banding" },
  { key: "tabColor", label: "Tab colour" },
];

const LOGO_TEXT = {
  built: "Logo bar: added to the Dashboard.",
  present: "Logo bar: already on the Dashboard.",
  skipped: "Logo bar: skipped. Its picture is not live on the site yet; it goes live with the next release, and a later run adds the bar.",
} as const;
/** A bar present with the old sized picture, which the plan rewrites to fit the bar; a check says it will be. */
const logoUpdatedText = (applied: boolean) => `Logo bar: already on the Dashboard; its picture ${applied ? "was" : "will be"} set to fit the bar, so it looks sharp.`;

/** The Logbook's phone layout; nothing when it isn't planned (the stop list says why). A check says it will be. */
const logbookText = (state: RestyleReport["logbookLayout"], applied: boolean) =>
  state === "changed" ? `Logbook: ${applied ? "laid out" : "will be laid out"} for phones (narrower columns, two-line exercise rows).` : state === "already" ? "Logbook: already laid out for phones." : null;

/**
 * The file's "Allow access" for pictures from outside Google, which the logo bar needs; nothing when there is no bar.
 * "switched on" is only past tense once batches were sent (an apply's fresh check is there); a check says it will be.
 */
const EXTERNAL_IMAGES_TEXT = {
  "switched on": "Pictures from outside Google: switched on for this file (Google’s “Allow access”, so the logo shows; it can’t be switched off again from the sheet).",
  "will switch on": "Pictures from outside Google: will be switched on for this file with the logo bar (Google’s “Allow access”, so the logo shows; it can’t be switched off again from the sheet).",
  "already on": "Pictures from outside Google: already allowed in this file.",
  "not needed": null,
} as const;
const externalImagesText = (state: RestyleReport["externalImages"], applied: boolean) => EXTERNAL_IMAGES_TEXT[state === "switched on" && !applied ? "will switch on" : state];

const DEFAULT_FONT_TEXT = {
  set: "Default font: set to Rubik.",
  refused: "Default font: Google refused it, so the cells with no font of their own got Rubik written.",
  ignored: "Default font: Google took it but did not keep it, so the cells with no font of their own got Rubik written.",
  already: "Default font: already Rubik.",
} as const;

const change = (c: RestyleChange) => `${c.from} → ${c.to} (${c.count})`;

/** A list of addresses or problems, the first `SHOW` and how many more. */
function Listed({ items, error = false }: { items: string[]; error?: boolean }) {
  return (
    <ul className={`${error ? "dash-err " : ""}m-0 mt-1 list-disc space-y-1 pl-5 text-[13px] [overflow-wrap:anywhere]`}>
      {items.slice(0, SHOW).map((p, i) => (
        <li key={i}>{p}</li>
      ))}
      {items.length > SHOW ? <li>and {items.length - SHOW} more</li> : null}
    </ul>
  );
}

/** One tab's distinct mappings, folded, with how many cells the plan writes there. */
function TabReport({ tab }: { tab: RestyleTabReport }) {
  return (
    <details>
      <summary className="cursor-pointer text-[13px]">
        <span className="font-semibold">{tab.tab}</span>: {tab.cellsChanged === 1 ? "1 cell changed" : `${tab.cellsChanged} cells changed`}
      </summary>
      <dl className="m-0 mt-1 flex flex-col gap-1 pl-4 text-[12px] [overflow-wrap:anywhere]">
        {KINDS.filter((k) => tab[k.key].length > 0).map((k) => (
          <div key={k.key}>
            <dt className="dash-muted inline">{k.label}: </dt>
            <dd className="m-0 inline">{tab[k.key].map(change).join("; ")}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** A Plan sheet look press's report under its outcome line: what stops it, the plan, what an apply left, the reads, the copy. */
export default function LookResultView({ outcome }: { outcome: SheetLookOutcome }) {
  const { plan, afterApply, reads } = outcome;
  // A stopped plan sends nothing, so it says nothing of the logo's new picture or the Logbook's layout.
  const stopped = (plan?.unmapped.length ?? 0) > 0;
  return (
    <div className="flex min-w-0 flex-col gap-3 text-[14px]">
      {plan && plan.unmapped.length > 0 ? (
        <div>
          <p className="m-0 text-[13px] font-semibold">Stopped by {plan.unmapped.length === 1 ? "1 thing" : `${plan.unmapped.length} things`} outside the mapping</p>
          <Listed items={plan.unmapped} error />
        </div>
      ) : null}
      {afterApply ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-[13px]">
          <li>
            <span className="dash-muted">A fresh check after it:</span> {afterApply.requests === 0 ? "nothing left to do" : `${afterApply.requests} requests left; press Check again`}
            {afterApply.unmapped.length > 0 ? `, ${afterApply.unmapped.length} unmapped` : ""}
          </li>
          <li>
            <span className="dash-muted">Border shape changed:</span> {afterApply.borderChanges.count === 0 ? "none" : `${afterApply.borderChanges.count} cells`}
            {afterApply.borderChanges.count > 0 ? <Listed items={afterApply.borderChanges.cells} /> : null}
          </li>
          <li>
            <span className="dash-muted">Protection changed:</span> {afterApply.protectionChanges.count === 0 ? "none" : `${afterApply.protectionChanges.count} ${afterApply.protectionChanges.count === 1 ? "rule" : "rules"}`}
            {afterApply.protectionChanges.count > 0 ? <Listed items={afterApply.protectionChanges.rules} /> : null}
          </li>
        </ul>
      ) : null}
      {outcome.defaultFont ? (
        <p className="m-0 text-[13px] [overflow-wrap:anywhere]">
          {DEFAULT_FONT_TEXT[outcome.defaultFont]}
          {outcome.defaultFontError ? ` (${outcome.defaultFontError})` : ""}
        </p>
      ) : null}
      {reads ? (
        <div>
          <p className="m-0 text-[13px] font-semibold">The app&apos;s sheet reads on the copy</p>
          <ul className="m-0 mt-1 flex list-none flex-col gap-1 p-0 text-[13px]">
            {reads.map((r) => (
              <li key={r.part}>
                {r.status === "not compared" ? (
                  <span className="dash-muted">
                    {r.part}: not compared; {r.note}
                  </span>
                ) : r.error ? (
                  <span className="dash-err">
                    {r.part}: fails, could not be read after the restyle ({r.error})
                  </span>
                ) : r.status === "fails" ? (
                  <>
                    <span className="dash-err">
                      {r.part}: fails, {r.added.length === 1 ? "1 new problem" : `${r.added.length} new problems`} after the restyle
                    </span>
                    <Listed items={r.added} error />
                  </>
                ) : r.status === "no new problems" ? (
                  <span>
                    {r.part}: no new problems ({r.before.length === 1 ? "1 problem" : `${r.before.length} problems`} the sheet had before the restyle)
                  </span>
                ) : (
                  <span>{r.part}: passes</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {plan ? (
        <div className="flex flex-col gap-1">
          <p className="m-0 text-[13px] font-semibold">The plan</p>
          {plan.report.tabs.map((t) => (
            <TabReport key={t.tab} tab={t} />
          ))}
          <p className="dash-muted m-0 text-[13px] [overflow-wrap:anywhere]">{plan.report.defaultFontNote}</p>
          <p className="dash-muted m-0 text-[13px]">{plan.logo === "present" && plan.report.logoUpdated && !stopped ? logoUpdatedText(afterApply !== undefined) : LOGO_TEXT[plan.logo]}</p>
          {externalImagesText(plan.report.externalImages, afterApply !== undefined) ? <p className="dash-muted m-0 text-[13px]">{externalImagesText(plan.report.externalImages, afterApply !== undefined)}</p> : null}
          {!stopped && logbookText(plan.report.logbookLayout, afterApply !== undefined) ? <p className="dash-muted m-0 text-[13px]">{logbookText(plan.report.logbookLayout, afterApply !== undefined)}</p> : null}
          {plan.report.words.length > 0 ? <p className="dash-muted m-0 text-[13px]">&ldquo;YELLOW cells&rdquo; lines reworded: {plan.report.words.join(", ")}</p> : null}
          {plan.report.protectedRanges.length > 0 ? <p className="dash-muted m-0 text-[13px]">Protection descriptions reworded: {plan.report.protectedRanges.join(", ")}</p> : null}
          {plan.report.otherYellow.length > 0 ? <p className="dash-muted m-0 text-[13px]">Other mentions of yellow, left as they are: {plan.report.otherYellow.join(", ")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
