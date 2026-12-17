import Link from "next/link";
import { importHistoryAction, readPartAction, readPlanAction } from "@/app/app/bring-in-actions";
import type { BringInState, SheetPart, StepState } from "@/lib/bring-in/state";
import { COACH_TIMEZONE } from "@/lib/demo";
import LinkSheetForm from "../checkins/LinkSheetForm";
import WhatsappNameForm from "../checkins/WhatsappNameForm";
import CheckSaveStep from "./CheckSaveStep";
import ConvertStep from "./ConvertStep";
import StepFrame, { type StepStatus } from "./StepFrame";
import UpdateSheetButton from "./UpdateSheetButton";

const PARTS: { part: SheetPart; title: string; what: string }[] = [
  { part: "training", title: "Training", what: "the training read" },
  { part: "supplements", title: "Supplements", what: "the supplements read" },
  { part: "dayNotes", title: "Day notes", what: "the day notes read" },
  { part: "dashboard", title: "Dashboard details", what: "the Dashboard details read" },
  { part: "standardTexts", title: "Standard texts", what: "the standard texts read" },
];

const day = new Intl.DateTimeFormat("en-US", { timeZone: COACH_TIMEZONE, day: "numeric", month: "short", year: "numeric" });
const done = (s: StepState): StepStatus => ({ kind: "done", at: s.at ? day.format(s.at) : null });
const READY: StepStatus = { kind: "ready" };

/**
 * The steps of Bring in sheet, in order, from `bringInState`: each says whether it is done (and when), or which step
 * comes first, and offers its buttons while it may run. The server checks the order again on every press.
 */
export default function BringInSteps({
  clientId,
  name,
  sheetFileId,
  whatsappName,
  state,
}: {
  clientId: string;
  name: string;
  sheetFileId: string | null;
  whatsappName: string | null;
  state: BringInState;
}) {
  const linked = state.sheetLinked.done;
  const converted = state.converted.done;
  const linkFirst: StepStatus = { kind: "locked", first: "Link the sheet first (step 2)." };

  const plan: StepStatus = !linked ? linkFirst : state.planRead.done ? done(state.planRead) : READY;
  const history: StepStatus = !linked
    ? linkFirst
    : state.historyImported.done
      ? done(state.historyImported)
      : converted
        ? { kind: "note", text: "Not imported: the sheet is already converted, so there is no Coaching tab to read it from." }
        : !state.planRead.done
          ? { kind: "locked", first: "Read the plan first (step 3)." }
          : READY;
  const convert: StepStatus = converted
    ? done(state.converted)
    : !linked
      ? linkFirst
      : !state.historyImported.done
        ? { kind: "locked", first: "Import the coaching history first (step 4)." }
        : READY;
  const partsDone = PARTS.every(({ part }) => state.parts[part].done);
  const parts: StepStatus = !converted ? { kind: "locked", first: "Convert the sheet first (step 5)." } : partsDone ? { kind: "done", at: null } : READY;

  return (
    <ol role="list" className="m-0 flex list-none flex-col gap-[22px] p-0">
      <li>
        <StepFrame n={1} title="Add the client" status={{ kind: "done", at: null }}>
          <p className="m-0 text-[14px]">
            {name} is in the app.{" "}
            <Link className="underline underline-offset-4" href={`/app?client=${clientId}`}>
              Open the client page
            </Link>
          </p>
        </StepFrame>
      </li>

      <li>
        <hr className="dash-hr mb-[22px]" />
        <StepFrame n={2} title="Link the sheet" status={linked ? done(state.sheetLinked) : READY}>
          <LinkSheetForm clientId={clientId} sheetFileId={sheetFileId} heading={false} />
        </StepFrame>
      </li>

      <li>
        <hr className="dash-hr mb-[22px]" />
        <StepFrame
          n={3}
          title="Read the plan"
          status={plan}
          about="Reads the Coaching (or Plan) tab and the three day tabs and checks every number the app works out against the sheet's. Save keeps it as plan version 1. The sheet is only read."
        >
          <CheckSaveStep clientId={clientId} action={readPlanAction} ready={plan.kind === "ready"} what="the plan read" />
        </StepFrame>
      </li>

      <li>
        <hr className="dash-hr mb-[22px]" />
        <StepFrame
          n={4}
          title="Import coaching history"
          status={history}
          about="Reads each week's phase and notes, the change log, the water targets and the show date from the Coaching tab, with the Daily Tracker's dates. The sheet is only read."
        >
          <CheckSaveStep clientId={clientId} action={importHistoryAction} ready={history.kind === "ready"} what="the history import" />
        </StepFrame>
      </li>

      <li>
        <hr className="dash-hr mb-[22px]" />
        <StepFrame
          n={5}
          title="Convert the sheet"
          status={convert}
          about="Check lists anything that blocks the conversion, by cell. Make a trial copy converts a private copy for you to look at. Apply converts the client's own sheet."
        >
          <ConvertStep clientId={clientId} ready={convert.kind === "ready"} />
          {converted ? (
            <p className="dash-muted m-0 max-w-[60ch] text-[13px]">
              Update sheet, at the end of step 6, then replaces the sheet&apos;s protection with the app&apos;s.
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <p className="dash-muted m-0 max-w-[60ch] text-[13px]">If Check says the sheet is already converted, press Update sheet to record it.</p>
              <UpdateSheetButton clientId={clientId} />
            </div>
          )}
        </StepFrame>
      </li>

      <li>
        <hr className="dash-hr mb-[22px]" />
        <StepFrame
          n={6}
          title="Hand-typed parts"
          status={parts}
          about="Each Check compares the part on the sheet with what Update sheet would write. Save hands the part to the app. When all five are saved, press Update sheet once."
        >
          <div className="flex flex-col gap-6 sm:pl-4">
            {PARTS.map(({ part, title, what }) => {
              const status: StepStatus = state.parts[part].done ? done(state.parts[part]) : READY;
              return (
                <StepFrame key={part} level={3} title={title} status={status}>
                  <CheckSaveStep clientId={clientId} action={readPartAction} ready={status.kind === "ready"} what={what} part={part} />
                </StepFrame>
              );
            })}
            <div className="flex flex-col gap-2">
              <h3 className="m-0 text-[14px] font-semibold">Update sheet</h3>
              <p className="dash-muted m-0 text-[13px]">{partsDone ? "Every part is saved: press it once." : "Once every part above is saved, press it once."}</p>
              <UpdateSheetButton clientId={clientId} />
            </div>
          </div>
        </StepFrame>
      </li>

      <li>
        <hr className="dash-hr mb-[22px]" />
        <StepFrame n={7} title="WhatsApp name" status={whatsappName ? { kind: "done", at: null } : READY} about="For when their first chat export arrives.">
          <WhatsappNameForm clientId={clientId} current={whatsappName} heading={false} />
        </StepFrame>
      </li>
    </ol>
  );
}
