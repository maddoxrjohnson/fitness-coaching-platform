import type { StandardTextsContent } from "./types";

/**
 * The standard texts of the blank master workbook, copied verbatim: the Dashboard's expectations
 * (B32:B36) and disclaimer (A39), the Daily Tracker's notes boxes (L7, P7, T7), and the day tabs' meal plan overview
 * (A11) and note lines (H11:H17), the same on all three day tabs. The coach's defaults start from these.
 */
export const MASTER_STANDARD_TEXTS: StandardTextsContent = {
  expectations: [
    "Be willing to make sacrifices to reach the outcome you have set for yourself.",
    "Stay coachable: listen, ask questions, and keep learning the craft so you get better at it.",
    "Consistency: results track adherence. Following the plan 5 of 7 days is about 70%, which is a C-minus. Aim for every day.",
    "Communication: we work as a team. Check in on time, answer in detail, and tell me early when you are struggling. I am not a mind reader.",
    "Honesty: I can only adjust the plan from accurate data. Mistakes are never punished or shamed; inaccurate updates stall your progress.",
  ],
  disclaimer:
    "Maddox Johnson is not a doctor or registered dietitian. The contents of these documents should not be taken as medical advice. Nothing here is intended to diagnose, treat, cure, or prevent any health problem, or to replace the advice of a physician. Consult your physician on matters regarding your health. Materials provided are not to be copied or shared.",
  trackerNotes: {
    log:
      "- Weigh yourself a MINIMUM of 3x per week, FASTED.\n  >> This should be DAILY when in prep.\n\n- Step on the scale AFTER you empty your bladder and BEFORE any food or liquid, wearing as little clothing as possible. Scale on a hard, even surface - no carpet.\n\n- Log your steps and cardio minutes the same day so nothing gets forgotten.",
    meals:
      "- Use the added salt shown in each meal's ADDED SALT box (default 1/4 tsp iodized salt).\n\n- 1 conservative free meal every week, replacing a meal on the plan.\n\n- Hit the daily water target shown on your day tab.\n\n- Space meals ~2.5-4 hours apart.",
    activity:
      "Cardio can be any form you prefer as long as it adds up to the prescribed minutes per session (stairmaster, incline treadmill, elliptical, etc.).\n\nCardio steps DO NOT count toward daily steps. Enter your bodyweight into the machine to track calorie burn and remove your smart watch.\n\nMaintain an AVG HR between 120-140 BPM.",
  },
  overview:
    "To swap a food, use the Food Swaps tab.\n\nOnly the pre- and post-workout meals need to be eaten in order; everything else can be moved. Leave ~2-4 hours between meals.\n\nWeigh each food as its name says (cooked / raw / dry).",
  noteLines: [
    "Add the salt shown in each meal's ADDED SALT box (default 1/4 tsp iodized salt).",
    "Rotation follows training: if you miss a lift day, do that lift on the day you return - do not shift the rotation.",
    "Space meals ~2.5-4 hours apart.",
    "",
    "",
    "",
    "",
  ],
};
