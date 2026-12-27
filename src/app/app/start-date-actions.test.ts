import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

const getDb = vi.fn(async () => ({}));
vi.mock("@/db/client", () => ({ getDb: () => getDb() }));
const requireCoach = vi.fn(async () => {});
vi.mock("@/lib/auth", () => ({ requireCoach: () => requireCoach() }));
const revalidatePath = vi.fn();
vi.mock("next/cache", () => ({ revalidatePath: (...a: unknown[]) => revalidatePath(...a) }));
const saveStartDate = vi.fn();
vi.mock("@/lib/billing/start-date", () => ({ saveStartDate: (...a: unknown[]) => saveStartDate(...a) }));

const { saveStartDateAction } = await import("./start-date-actions");

const save = (startsOn = "2027-01-04") => {
  const f = new FormData();
  f.set("clientId", "c1");
  f.set("startsOn", startsOn);
  return saveStartDateAction({ status: "idle" }, f);
};

beforeEach(() => {
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db"); // not the demo
  for (const m of [getDb, revalidatePath, saveStartDate]) m.mockClear();
  requireCoach.mockReset();
  requireCoach.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe("saveStartDateAction", () => {
  it("is refused in the demo and to anyone signed out, before the database", async () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(await save()).toEqual({ status: "error", message: "Start dates cannot be changed in the shared demo." });
    // What requireCoach throws for a signed-out request: Next's redirect error.
    requireCoach.mockRejectedValue(Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" }));
    await expect(save()).rejects.toThrow("signed out");
    expect(getDb).not.toHaveBeenCalled();
  });

  it("saves what was typed and says how far they are paid", async () => {
    saveStartDate.mockResolvedValue({ ok: true, changed: true, paidThrough: "2027-02-04", missed: null });
    expect(await save()).toEqual({ status: "saved", message: "Start date saved. Paid through Feb 4, 2027." });
    expect(saveStartDate).toHaveBeenCalledWith({}, "c1", "2027-01-04", expect.any(Date));
    expect(revalidatePath.mock.calls).toEqual([["/app"], ["/app/pipeline"]]);
    saveStartDate.mockResolvedValue({ ok: true, changed: false });
    expect(await save()).toEqual({ status: "saved", message: "No changes to save." });
  });

  it("says when Stripe may act before the overnight change", async () => {
    saveStartDate.mockResolvedValue({ ok: true, changed: true, paidThrough: "2027-02-10", missed: { on: "2027-01-22", cancelling: false } });
    expect(await save()).toEqual({
      status: "saved",
      message: "Start date saved. Paid through Feb 10, 2027. The change is made overnight. If Stripe reaches its old date, Jan 22, 2027, before that, it takes the next payment, which still counts from this start date.",
    });
    saveStartDate.mockResolvedValue({ ok: true, changed: true, paidThrough: "2027-02-10", missed: { on: "2027-01-22", cancelling: true } });
    expect(await save()).toEqual({
      status: "saved",
      message: "Start date saved. Paid through Feb 10, 2027. The change is made overnight. If Stripe reaches its old date, Jan 22, 2027, before that, it ends this plan. The plan then shows as ended, but they are still paid through the date above.",
    });
  });

  it("passes on why a date was refused", async () => {
    saveStartDate.mockResolvedValue({ ok: false, errors: { startsOn: "Enter a real date" } });
    expect(await save("")).toEqual({ status: "error", message: "Fix the highlighted fields.", errors: { startsOn: "Enter a real date" } });
    saveStartDate.mockResolvedValue({ ok: false, message: "That client no longer exists." });
    expect(await save()).toEqual({ status: "error", message: "That client no longer exists." });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe("the start date", () => {
  it("is read by no page or form a client sees", () => {
    const under = (dir: string) => readdirSync(dir, { recursive: true, encoding: "utf8" }).map((f) => `${dir}/${f}`);
    const files = [...under("src/app"), ...under("src/components"), ...under("src/lib/intake")].filter(
      (f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && !f.startsWith("src/app/app/") && !f.startsWith("src/components/dashboard/"),
    );
    expect(files).toEqual(expect.arrayContaining(["src/app/terms/page.tsx", "src/components/checkout/BillingChoice.tsx", "src/lib/intake/submit.ts"]));
    for (const f of files) expect(readFileSync(f, "utf8"), f).not.toMatch(/startsOn|starts_on|startDate|start_date|start-date/);
  });
});
