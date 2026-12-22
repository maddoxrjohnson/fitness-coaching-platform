export type PlanFormState = {
  status: "idle" | "saved" | "error";
  message?: string;
  errors?: Record<string, string>;
};

/** What a save says when the plan already holds every value sent: nothing is recorded, the reason included. */
export const NOTHING_TO_SAVE = "No changes to save.";

/**
 * What a save says when the saved plan is another one than the form started from. The page then follows it but for the parts
 * the coach edited, and a part is wider than a section (use-plan-values.ts), so the list can hold fields he never touched.
 */
export const PLAN_MOVED =
  "Not saved: this plan changed since you opened it. Check What will change before you save again: it can also list things you did not edit, which saving would put back to how they were.";

/** What a save says to a form that does not name the plan it started from: a page still open from before the editor did. */
export const PLAN_FORM_OLD = "Not saved: this page has been open since before the app was updated. Copy anything you typed, reload the page, then save again.";

/** The reason box once a save returns: emptied when the reason it sent was recorded, kept when the save was refused or had nothing to save. */
export const reasonAfter = (state: PlanFormState, reason: string, sent: string): string =>
  state.status === "saved" && state.message !== NOTHING_TO_SAVE && reason === sent ? "" : reason;
