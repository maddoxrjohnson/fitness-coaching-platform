import type { FormEvent } from "react";
import { expect, it, vi } from "vitest";
import { MASTER_STANDARD_TEXTS } from "@/lib/plan/standard-texts-master";
import { emptyPlan } from "@/lib/plan/types";
import { runHook } from "../test-hook";
import PlanForm from "./PlanForm";

// There is no DOM in these tests: what the form sends to its action is kept here.
const sent = vi.hoisted(() => [] as FormData[]);
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useActionState: (_action: unknown, idle: unknown) => [idle, (data: FormData) => void sent.push(data), false],
  startTransition: (run: () => void) => run(),
}));

it("sends the plan's values with the stamp of the plan they started from, the one shown last", () => {
  const props = {
    clientId: "c1",
    foods: [],
    seasoning: { seasonings: [], tspOptions: [] },
    exerciseNames: [],
    supplementNames: [],
    contact: { name: "Test Client", email: null, phone: null },
    standardTextDefaults: MASTER_STANDARD_TEXTS,
    today: "2026-11-13",
    intakeDob: "1990-04-05", // an unsaved edit from the start, so there is something to save
    action: async () => ({ status: "idle" as const }),
  };
  const newer = emptyPlan();
  newer.cardio.notes = "Test newer notes";
  const [first, second] = runHook(
    [
      { initial: emptyPlan(), stamp: "1-test" },
      { initial: newer, stamp: "2-test" },
    ],
    (plan) => PlanForm({ ...props, ...plan }),
  );
  for (const form of [first, second]) (form.props as { onSubmit: (e: FormEvent) => void }).onSubmit({ preventDefault: () => {} } as never);
  expect(sent.map((d) => [d.get("clientId"), d.get("base"), d.get("cardio.notes"), d.get("dashboard.dob")])).toEqual([
    ["c1", "1-test", "", "1990-04-05"],
    ["c1", "2-test", "Test newer notes", "1990-04-05"],
  ]);
});
