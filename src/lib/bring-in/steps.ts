/**
 * The one-time steps that bring an existing client's hand-built sheet into the app, in the order the Bring in sheet
 * page runs them: read the plan (saved as plan v1), import the coaching history, convert the sheet (a check, a trial
 * on a private copy, then the conversion itself), and take over each hand-typed part (training, supplements, day notes,
 * Dashboard details, standard texts). Each began as a standalone script (since removed); the checks, refusals and
 * wording are theirs, run here on the database and Google connection the caller passes (the server's, for the page). A
 * step that writes takes a `mode`: "check" reads and writes nothing; "save" runs every check again and writes only if
 * none refuses, so a sheet changed after its Check is refused, not saved.
 *
 * Results are plain data for the coach's own page and say what the scripts printed: mostly counts, cell addresses and
 * the app's own messages, never a client's name, contact details or the client's file id. The plan read, as its script
 * did, also shows the app's and the sheet's value of each computed cell that differs (cut short) and the name of a food
 * the food bank does not know; the trial copy's own link is given for the coach to open and trash it.
 *
 * Each step first refuses when it is out of turn (`bringInState`: the step before it not done, or this one done
 * already), before any Google sign-in, and so do most of the other database refusals; a few (a plan read with the
 * client's plan saved meanwhile, the history import's refusals that depend on the sheet) come after the read. An
 * expired or missing Google connection (`GoogleTokenExpired`) and any unexpected error are thrown for the caller, which
 * shows `printableError`.
 */

export { convertApply, convertCheck, convertTrialCopy, type TrialCopyResult } from "./convert";
export { importHistory } from "./import-history";
export { readPart } from "./read-part";
export { readPlan } from "./read-plan";
export type { StepMode, StepResult } from "./step-shared";
