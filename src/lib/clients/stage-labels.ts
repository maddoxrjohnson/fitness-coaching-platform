/** The stages the coach can set by hand, in pipeline order. No database imports, so client components can use it. */
export const STAGES = ["approved", "paid", "plan_in_progress", "active", "lapsed", "archived"] as const;
export type Stage = (typeof STAGES)[number];

export const STAGE_LABELS: Record<Stage, string> = {
  approved: "Approved",
  paid: "Paid",
  plan_in_progress: "Plan in progress",
  active: "Active",
  lapsed: "Lapsed",
  archived: "Archived",
};

/** Stages before check-in tracking starts. */
export const ONBOARDING: readonly Stage[] = ["approved", "paid", "plan_in_progress"];

/** Stages where coaching has ended; the 12-month deletion clock runs from the move into one of them. */
export const ENDED: readonly Stage[] = ["lapsed", "archived"];
export const hasEnded = (stage: string): stage is "lapsed" | "archived" => (ENDED as readonly string[]).includes(stage);
