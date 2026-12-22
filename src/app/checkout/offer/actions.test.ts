import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../../db/schema";
import { applyMigrations } from "../../../db/migrate-sql";
import { testPg } from "../../../db/test-pg";

let db: ReturnType<typeof drizzle<typeof schema>>;
const create = vi.fn(async () => ({ id: "cs_test_offer_action", url: "https://checkout.stripe.example/c/pay/cs_test_offer_action" }));
type Session = { status: string | null; url: string | null; mode: string | null; amountCents: number | null; currency: string | null };
const retrieve = vi.fn(async (): Promise<Session | null> => null);
const expire = vi.fn<(id: string) => Promise<void>>(async () => {});
const redirect = vi.fn((url: string) => {
  throw new Error(`redirect:${url}`);
});
vi.mock("@/db/client", () => ({ getDb: async () => db }));
// A fresh test-net address each test, so the per-address limits never carry over.
let ip = "192.0.2.1";
let ipCount = 0;
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": ip }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));
const configured = vi.fn(() => true);
vi.mock("@/lib/billing/stripe", () => ({ stripeConfigured: () => configured(), offerStripe: () => ({ create, retrieve, expire }) }));

const HUMAN = { isHuman: true, isBot: false, isVerifiedBot: false, bypassed: false };
const checkBotId = vi.fn(async () => HUMAN);
vi.mock("botid/server", () => ({ checkBotId: () => checkBotId() }));

// Work left for after the response (reportSiteFailure), run by `reported`.
const afterQueue: (() => unknown)[] = [];
vi.mock("next/server", () => ({ after: (fn: () => unknown) => void afterQueue.push(fn) }));
/** Runs what was left for after the response, then the site failures on record. */
async function reported() {
  for (const fn of afterQueue.splice(0)) await fn();
  return (await db.select().from(schema.auditLog)).filter((a) => a.action === "site.failed").map((a) => a.meta);
}

const { payOfferAction } = await import("./actions");
const { offerSpot } = await import("@/lib/billing/offer");

function form(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries({ billing: "once", ...over })) f.set(k, v);
  return f;
}

/** A fictional waitlist entry with its intake, offered a spot; returns its link token. */
async function offered(): Promise<string> {
  const [row] = await db
    .insert(schema.checkouts)
    .values({ name: "Jordan Test", email: "jordan@example.com", phone: "(555) 555-0100", timezone: "UTC", plan: "upfront", months: 3, amountCents: 42000, currency: "USD", status: "waitlist", intakeNeeded: true, waitlistedAt: new Date() })
    .returning({ id: schema.checkouts.id });
  await db.insert(schema.intakes).values({ checkoutId: row.id, formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: "Jordan Test", signedAt: new Date() });
  const r = await offerSpot(db, row.id);
  if (!r.ok) throw new Error(r.message);
  return r.token;
}

const UNAVAILABLE = { status: "error", message: "Payments are not available right now. Try again later." };

beforeAll(async () => {
  const pg = testPg();
  await applyMigrations((s) => pg.exec(s));
  db = drizzle(pg, { schema });
});

beforeEach(async () => {
  afterQueue.length = 0;
  await db.delete(schema.stripeEvents);
  await db.delete(schema.auditLog);
  create.mockClear();
  retrieve.mockClear();
  redirect.mockClear();
  configured.mockReturnValue(true);
  checkBotId.mockReset();
  checkBotId.mockResolvedValue(HUMAN);
  ip = `192.0.2.${++ipCount}`;
  vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
  vi.stubEnv("SITE_URL", "");
  await db.delete(schema.checkouts);
  await db.delete(schema.siteSettings);
});

describe("payOfferAction", () => {
  it("sends a live offer to Stripe at the saved price, returning to the thank-you page", async () => {
    const token = await offered();
    await expect(payOfferAction({ status: "idle" }, form({ t: token }))).rejects.toThrow("redirect:https://checkout.stripe.example/c/pay/cs_test_offer_action");
    expect(create.mock.calls[0]).toMatchObject([{ mode: "payment", success_url: "http://localhost:3000/checkout/done" }, { idempotencyKey: expect.stringMatching(/^offer-/) }]);
    const [row] = await db.select().from(schema.checkouts);
    expect(row).toMatchObject({ status: "waitlist", stripeSessionId: "cs_test_offer_action", sessionStartedAt: expect.any(Date) });
  });

  it("opens a subscription when they pick Renew, and asks when they picked nothing", async () => {
    const token = await offered();
    expect(await payOfferAction({ status: "idle" }, form({ t: token, billing: "" }))).toEqual({ status: "error", message: "Fix the highlighted field.", billing: "Choose Renew automatically or Pay once." });
    // A page from before the choice sends nothing about it.
    const old = form({ t: token });
    old.delete("billing");
    expect(await payOfferAction({ status: "idle" }, old)).toEqual({ status: "error", message: "Payment could not start. Reload the page and try again." });
    expect(create).not.toHaveBeenCalled();
    await expect(payOfferAction({ status: "idle" }, form({ t: token, billing: "renew" }))).rejects.toThrow("redirect:");
    expect(create.mock.calls[0]).toMatchObject([{ mode: "subscription", line_items: [{ price_data: { unit_amount: 42000, recurring: { interval_count: 3 } } }] }, {}]);
  });

  it("says a link that is not ours, unknown or expired is gone, without calling Stripe", async () => {
    expect(await payOfferAction({ status: "idle" }, form({ t: "short" }))).toEqual({ status: "gone" });
    expect(await payOfferAction({ status: "idle" }, form({ t: "A".repeat(43) }))).toEqual({ status: "gone" });
    const token = await offered();
    await db.update(schema.checkouts).set({ offeredAt: new Date(Date.now() - 15 * 86_400_000) });
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual({ status: "gone" });
    expect(create).not.toHaveBeenCalled();
  });

  it("says a payment already made through Stripe is being processed", async () => {
    const token = await offered();
    await db.update(schema.checkouts).set({ stripeSessionId: "cs_test_done", sessionStartedAt: new Date() });
    retrieve.mockResolvedValueOnce({ status: "complete", url: null, mode: "payment", amountCents: 42000, currency: "usd" });
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual({ status: "paid" });
    expect(create).not.toHaveBeenCalled();
  });

  it("refuses the honeypot, the demo, a bot, a failed bot check and missing Stripe keys, before Stripe", async () => {
    const token = await offered();
    expect(await payOfferAction({ status: "idle" }, form({ t: token, company_url_2: "x" }))).toEqual(UNAVAILABLE);
    configured.mockReturnValueOnce(false);
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual(UNAVAILABLE);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    checkBotId.mockResolvedValueOnce({ ...HUMAN, isHuman: false, isBot: true });
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual(UNAVAILABLE);
    warn.mockRestore();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    checkBotId.mockRejectedValueOnce(new Error("no botid"));
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual(UNAVAILABLE);
    log.mockRestore();
    vi.stubEnv("DATABASE_URL", "");
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual({ status: "demo" });
    expect(create).not.toHaveBeenCalled();
  });

  it("logs a Stripe failure by name and code only, never the token", async () => {
    const token = await offered();
    create.mockRejectedValueOnce(Object.assign(new TypeError(`bad cancel_url ...?t=${token}`), { code: "url_invalid" }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual(UNAVAILABLE);
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(token);
    log.mockRestore();
    expect(await reported()).toEqual([{ what: "offer", error: "TypeError", code: "url_invalid" }]);
    // Rolled back: no session stored.
    const [row] = await db.select().from(schema.checkouts);
    expect(row.stripeSessionId).toBeNull();
  });

  it("limits presses per address", async () => {
    const token = await offered();
    retrieve.mockResolvedValue({ status: "open", url: "https://checkout.stripe.example/c/pay/cs_test_offer_action", mode: "payment", amountCents: 42000, currency: "usd" });
    for (let i = 0; i < 30; i++) await expect(payOfferAction({ status: "idle" }, form({ t: token }))).rejects.toThrow("redirect:");
    expect(await payOfferAction({ status: "idle" }, form({ t: token }))).toEqual({ status: "error", message: "Too many tries right now. Try again later." });
    expect(create).toHaveBeenCalledTimes(1);
    retrieve.mockResolvedValue(null);
  });
});
