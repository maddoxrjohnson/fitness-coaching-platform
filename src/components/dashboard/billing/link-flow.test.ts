import { describe, expect, it } from "vitest";
import { type FlowState, type Found, type Preview, flowFor, flowReducer, initialFlow, monthsEdit, previewCurrent, validMonths } from "./link-flow";

// All data here is made up.

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

const found = (over: Partial<Found> = {}): Found => ({
  status: "done",
  fixedCustomerId: null,
  goneCustomerId: null,
  searchedId: null,
  customers: [
    { id: "cus_A", name: "Casey Fixture", email: "casey@example.com", createdOn: "2026-11-21", paidInvoices: 1, oneOffs: 0, subscriptions: 1, linkedTo: null },
    { id: "cus_X", name: "Casey Fixture", email: null, createdOn: "2026-10-01", paidInvoices: 0, oneOffs: 0, subscriptions: 0, linkedTo: "Dana Other" },
  ],
  guestPayments: [{ sessionId: "cs_test_1", email: "casey@example.com", paidOn: "2026-10-19", amountCents: 39000, currency: "USD", recorded: false, recordedElsewhere: false }],
  ...over,
});

const preview = (months: Record<string, number>, paidThrough = "2027-01-19"): Preview => ({
  status: "done",
  add: Object.entries(months).map(([id, m]) => ({ id, paidOn: "2026-10-19", kind: "upfront" as const, amountCents: 39000, currency: "USD", paidThrough, months: m })),
  alreadyRecorded: 0,
  subscriptions: [],
  months,
  paidThrough,
  currentPaidThrough: null,
});

const run = (state: FlowState, ...actions: Parameters<typeof flowReducer>[1][]) => actions.reduce(flowReducer, state);

/** A flow for client A on its preview of one one-off at 2 months. */
function previewed(): FlowState {
  return run(
    initialFlow(A),
    { type: "request", clientId: A, seq: 1, title: "Link to Stripe" },
    { type: "found", clientId: A, seq: 1, found: found() },
    { type: "toggle", sessionId: "cs_test_1", on: true },
    { type: "request", clientId: A, seq: 2 },
    { type: "previewed", clientId: A, seq: 2, preview: preview({ pi_1: 2 }) },
  );
}

describe("the Link to Stripe flow's state", () => {
  it("never shows or uses one client's flow for another, and drops the old client's answers", () => {
    const a = previewed();
    expect(flowFor(a, B)).toEqual(initialFlow(B));
    // An answer for A that lands after the page moved to B changes nothing of B's flow.
    const b = run(a, { type: "request", clientId: B, seq: 3, title: "Link to Stripe" }, { type: "found", clientId: A, seq: 3, found: found() });
    expect(b).toMatchObject({ clientId: B, step: "closed", found: null, guests: [], preview: null });
  });

  it("keeps the title of the flow that was opened, though the page then offers Refresh", () => {
    const done = run(previewed(), { type: "request", clientId: A, seq: 3 }, { type: "saved", clientId: A, seq: 3, message: "Recorded 1 payment." });
    expect(done).toMatchObject({ step: "done", title: "Link to Stripe", saved: "Recorded 1 payment." });
  });

  it("picks a searched customer only when it can be chosen", () => {
    const linkedElsewhere = run(initialFlow(A), { type: "request", clientId: A, seq: 1 }, { type: "found", clientId: A, seq: 1, found: found({ searchedId: "cus_X" }) });
    expect(linkedElsewhere.customerId).toBeNull();
    const fine = run(initialFlow(A), { type: "request", clientId: A, seq: 1 }, { type: "found", clientId: A, seq: 1, found: found({ searchedId: "cus_A" }) });
    expect(fine.customerId).toBe("cus_A");
    const fixed = run(initialFlow(A), { type: "request", clientId: A, seq: 1 }, { type: "found", clientId: A, seq: 1, found: found({ fixedCustomerId: "cus_A", searchedId: "cus_A" }) });
    expect(fixed.customerId).toBe("cus_A");
  });

  it("lets a client whose customer was deleted in Stripe pick another, or none", () => {
    const gone = found({ goneCustomerId: "cus_Gone" });
    const searched = run(initialFlow(A), { type: "request", clientId: A, seq: 1 }, { type: "found", clientId: A, seq: 1, found: { ...gone, searchedId: "cus_A" } });
    expect(searched.customerId).toBe("cus_A");
    const none = run(initialFlow(A), { type: "request", clientId: A, seq: 1 }, { type: "found", clientId: A, seq: 1, found: gone });
    expect(none.customerId).toBeNull();
    // The one already chosen stays chosen on a new search.
    const kept = run(none, { type: "pick", customerId: "cus_A" }, { type: "request", clientId: A, seq: 2 }, { type: "found", clientId: A, seq: 2, found: gone });
    expect(kept.customerId).toBe("cus_A");
  });

  it("opens Save only while the preview shown is for the months in the boxes", () => {
    const a = previewed();
    expect(previewCurrent(a)).toBe(true);
    // The coach changes the months; the re-preview fails: the old preview stays, but Save is closed.
    const failed = run(a, { type: "months", id: "pi_1", text: "3" }, { type: "request", clientId: A, seq: 3 }, { type: "failed", clientId: A, seq: 3, message: "Stripe didn't answer. Try again." });
    expect(failed.preview?.paidThrough).toBe("2027-01-19");
    expect(failed.error).toBe("Stripe didn't answer. Try again.");
    expect(previewCurrent(failed)).toBe(false);
    // An invalid box closes it too.
    expect(previewCurrent(run(a, { type: "months", id: "pi_1", text: "0" }))).toBe(false);
    // A preview for the new months opens it again.
    const again = run(failed, { type: "request", clientId: A, seq: 4 }, { type: "previewed", clientId: A, seq: 4, preview: preview({ pi_1: 3 }, "2027-04-19") });
    expect(previewCurrent(again)).toBe(true);
  });

  it("ignores an older preview answering late, and never overwrites what the coach typed with the server's echo", () => {
    const a = previewed();
    // Typed 3 (request 3), then 4 (request 4); request 3's answer comes in last.
    const typed = run(a, { type: "months", id: "pi_1", text: "3" }, { type: "request", clientId: A, seq: 3 }, { type: "months", id: "pi_1", text: "4" }, { type: "request", clientId: A, seq: 4 });
    const late = run(typed, { type: "previewed", clientId: A, seq: 3, preview: preview({ pi_1: 3 }, "2027-04-19") });
    expect(late.monthsText).toEqual({ pi_1: "4" });
    expect(late.preview?.months).toEqual({ pi_1: 2 });
    // The latest answer, for 4, opens Save; one still being typed ("1" on the way to "12") keeps its box.
    const latest = run(late, { type: "months", id: "pi_1", text: "1" }, { type: "previewed", clientId: A, seq: 4, preview: preview({ pi_1: 4 }, "2027-05-19") });
    expect(latest.monthsText).toEqual({ pi_1: "1" });
    expect(previewCurrent(latest)).toBe(false);
  });

  it("keeps valid months after Back, and gives a new one-off its guess", () => {
    const a = run(previewed(), { type: "months", id: "pi_1", text: "5" }, { type: "back" });
    expect(validMonths(a.monthsText)).toEqual({ pi_1: 5 });
    const next = run(a, { type: "request", clientId: A, seq: 9 }, { type: "previewed", clientId: A, seq: 9, preview: preview({ pi_1: 5, pi_2: 3 }) });
    expect(next.monthsText).toEqual({ pi_1: "5", pi_2: "3" });
    expect(previewCurrent(next)).toBe(true);
  });

  it("gives an invalid box the server's months after Back then Preview, keeping the valid ones", () => {
    const two = run(
      previewed(),
      { type: "request", clientId: A, seq: 3 },
      { type: "previewed", clientId: A, seq: 3, preview: preview({ pi_1: 2, pi_2: 4 }) },
      { type: "months", id: "pi_1", text: "5" },
      { type: "months", id: "pi_2", text: "0" },
      { type: "back" },
    );
    // Preview from the find step sends only the valid box; the server guesses the other.
    const next = run(two, { type: "request", clientId: A, seq: 4 }, { type: "previewed", clientId: A, seq: 4, preview: preview({ pi_1: 5, pi_2: 3 }) });
    expect(next.monthsText).toEqual({ pi_1: "5", pi_2: "3" });
    expect(previewCurrent(next)).toBe(true);
    // On the preview step an invalid box mid-edit is never replaced.
    const editing = run(next, { type: "months", id: "pi_2", text: "" }, { type: "request", clientId: A, seq: 5 }, { type: "previewed", clientId: A, seq: 5, preview: preview({ pi_1: 5, pi_2: 3 }) });
    expect(editing.monthsText).toEqual({ pi_1: "5", pi_2: "" });
    expect(previewCurrent(editing)).toBe(false);
  });

  it("ignores an answer to a closed flow", () => {
    const closed = run(previewed(), { type: "request", clientId: A, seq: 3 }, { type: "close" }, { type: "saved", clientId: A, seq: 3, message: "late" });
    expect(closed).toMatchObject({ step: "closed", saved: null });
  });
});

describe("an edit to a months box", () => {
  const boxes = { pi_1: "2", pi_2: "3" };

  it("is refused while Save runs", () => {
    expect(monthsEdit(boxes, "pi_1", "4", true)).toEqual({ accept: false, preview: null });
  });

  it("is accepted while a preview runs, and previews again with the new value once every box is valid", () => {
    expect(monthsEdit(boxes, "pi_1", "12", false)).toEqual({ accept: true, preview: { pi_1: 12, pi_2: 3 } });
  });

  it("previews nothing while the edit, or another box, leaves a box invalid", () => {
    expect(monthsEdit(boxes, "pi_1", "", false)).toEqual({ accept: true, preview: null });
    expect(monthsEdit(boxes, "pi_1", "49", false)).toEqual({ accept: true, preview: null });
    expect(monthsEdit({ pi_1: "2", pi_2: "x" }, "pi_1", "4", false)).toEqual({ accept: true, preview: null });
  });
});
