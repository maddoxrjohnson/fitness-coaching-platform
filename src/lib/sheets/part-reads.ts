/**
 * The app's reads of the five parts a coach types by hand on a client's sheet: what each asks Google for, how its answer
 * loads, which of its labels differ from the template, and the read. Bring in sheet saves what they find into the plan
 * (../bring-in/read-part.ts); the Plan sheet look page runs them on a trial copy, before the restyle and after
 * (../sheet-look/steps.ts).
 */
import { DASHBOARD_READ_FIELDS, DASHBOARD_READ_RANGE, dashboardFromSheet, dashboardLayoutProblems, dashboardTabFromResponse } from "./dashboard-read";
import { DAY_NOTES_READ_FIELDS, DAY_NOTES_READ_RANGES, dayNotesFromSheet, dayNotesLayoutProblems, dayNotesTabsFromResponse } from "./day-notes-read";
import type { SheetReadResponse } from "./sheet-read";
import { STANDARD_TEXTS_READ_FIELDS, STANDARD_TEXTS_READ_RANGES, standardTextsFromSheet, standardTextsLayoutProblems, standardTextsTabsFromResponse } from "./standard-texts-read";
import { SUPPLEMENTS_READ_FIELDS, SUPPLEMENTS_READ_RANGE, supplementsFromSheet, supplementsLayoutProblems, supplementsTabFromResponse } from "./supplements-read";
import { TRAINING_READ_FIELDS, TRAINING_READ_RANGE, trainingFromSheet, trainingLayoutProblems, trainingTabFromResponse } from "./training-read";

export type PartRead<Tab, Read extends { problems: string[] }> = {
  /** As the reports name the part. */
  name: string;
  /** The ranges and fields of the part's one `spreadsheets.get`. */
  query: string;
  /** Throws when the file does not have the part's tab. */
  load: (body: SheetReadResponse) => Tab;
  /** The labels that differ from the template. With any, `read` must not run: the cells would mean something else. */
  layout: (tab: Tab) => string[];
  /** `today` is the client's date, which settles a two-digit year of birth. */
  read: (tab: Tab, today: string) => Read;
};

const part = <Tab, Read extends { problems: string[] }>(read: PartRead<Tab, Read>) => read;
const rangesQuery = (ranges: readonly string[], fields: string) => `${ranges.map((range) => `ranges=${encodeURIComponent(range)}`).join("&")}&fields=${encodeURIComponent(fields)}`;

export const PART_READS = {
  training: part({
    name: "training",
    query: rangesQuery([TRAINING_READ_RANGE], TRAINING_READ_FIELDS),
    load: trainingTabFromResponse,
    layout: trainingLayoutProblems,
    read: trainingFromSheet,
  }),
  supplements: part({
    name: "supplements",
    query: rangesQuery([SUPPLEMENTS_READ_RANGE], SUPPLEMENTS_READ_FIELDS),
    load: supplementsTabFromResponse,
    layout: supplementsLayoutProblems,
    read: supplementsFromSheet,
  }),
  dayNotes: part({
    name: "day notes",
    query: rangesQuery(DAY_NOTES_READ_RANGES, DAY_NOTES_READ_FIELDS),
    load: dayNotesTabsFromResponse,
    layout: dayNotesLayoutProblems,
    read: dayNotesFromSheet,
  }),
  dashboard: part({
    name: "Dashboard details",
    query: rangesQuery([DASHBOARD_READ_RANGE], DASHBOARD_READ_FIELDS),
    load: dashboardTabFromResponse,
    layout: dashboardLayoutProblems,
    read: dashboardFromSheet,
  }),
  standardTexts: part({
    name: "standard texts",
    query: rangesQuery(STANDARD_TEXTS_READ_RANGES, STANDARD_TEXTS_READ_FIELDS),
    load: standardTextsTabsFromResponse,
    layout: standardTextsLayoutProblems,
    read: standardTextsFromSheet,
  }),
};
