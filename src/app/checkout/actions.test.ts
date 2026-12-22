import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../db/schema";
import { applyMigrations } from "../../db/migrate-sql";
import { testPg } from "../../db/test-pg";

let db: ReturnType<typeof drizzle<typeof schema>>;
const create = vi.fn(async () => ({ id: "cs_test_action", url: "https://checkout.stripe.example/c/pay/cs_test_action" }));
const redirect = vi.fn((url: string) => {
  throw new Error(`redirect:${url}`);
});
vi.mock("@/db/client", () => ({ getDb: async () => db }));
// The client address is a test-net one, set per test where the per-address limits matter.
let ip = "192.0.2.1";
let ipCount = 0;
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "localhost:3000", "x-real-ip": ip }) }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => redirect(url) }));
const expire = vi.fn<(id: string) => Promise<void>>(async () => {});
const configured = vi.fn(() => true);
vi.mock("@/lib/billing/stripe", () => ({
  stripeConfigured: () => configured(),
  getStripe: () => ({ checkout: { sessions: { create } } }),
  expireSession: (id: string) => expire(id),
}));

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

const { startCheckoutAction } = await import("./actions");
const { saveMaxClients } = await import("@/lib/site/capacity-store");

// Fictional payer only.
function form(over: Record<string, string> = {}): FormData {
  const f = new FormData();
  const fields = { name: "Avery Test", email: "avery@example.com", phone: "(555) 555-0100", timezone: "America/Chicago", agree: "on", months: "3", billing: "once", ...over };
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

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
  redirect.mockClear();
  configured.mockReturnValue(true);
  checkBotId.mockReset();
  checkBotId.mockResolvedValue(HUMAN);
  // A fresh address each test, so the per-address limits never carry over.
  ip = `192.0.2.${++ipCount}`;
  await db.delete(schema.checkouts);
});

describe("startCheckoutAction", () => {
  it("in the demo, never calls Stripe or keeps the details", async () => {
    vi.stubEnv("DATABASE_URL", "");
    expect(await startCheckoutAction({ status: "idle" }, form())).toEqual({ status: "demo" });
    expect(create).not.toHaveBeenCalled();
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
  });

  it("outside the demo, saves the checkout and sends the visitor to Stripe's page", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "");
    await expect(startCheckoutAction({ status: "idle" }, form())).rejects.toThrow("redirect:https://checkout.stripe.example/c/pay/cs_test_action");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]).toMatchObject([{ mode: "payment", success_url: expect.stringMatching(/^http:\/\/localhost:3000\/intake\?t=[A-Za-z0-9_-]{43}$/) }, { idempotencyKey: expect.any(String) }]);
    expect(await db.select().from(schema.checkouts)).toEqual([expect.objectContaining({ amountCents: 42000, stripeSessionId: "cs_test_action" })]);
  });

  it("closes the Stripe page the same email opened before", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "");
    await expect(startCheckoutAction({ status: "idle" }, form())).rejects.toThrow("redirect:");
    expire.mockClear();
    create.mockResolvedValueOnce({ id: "cs_test_second", url: "https://checkout.stripe.example/c/pay/cs_test_second" });
    await expect(startCheckoutAction({ status: "idle" }, form())).rejects.toThrow("redirect:https://checkout.stripe.example/c/pay/cs_test_second");
    expect(expire.mock.calls).toEqual([["cs_test_action"]]);
  });

  it("refuses a bot that fills the hidden field, and a plan not on offer", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    expect(await startCheckoutAction({ status: "idle" }, form({ company_url_2: "x" }))).toMatchObject({ status: "error" });
    expect(await startCheckoutAction({ status: "idle" }, form({ months: "5" }))).toMatchObject({ status: "error", errors: { plan: expect.any(String) } });
    expect(create).not.toHaveBeenCalled();
  });

  it("asks for Renew or Pay once, with its own error, before anything else happens", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    expect(await startCheckoutAction({ status: "idle" }, form({ billing: "" }))).toEqual({
      status: "error",
      message: "Fix the highlighted fields.",
      errors: { billing: "Choose Renew automatically or Pay once." },
    });
    expect(checkBotId).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("opens a subscription for the whole term when they pick Renew", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "");
    await expect(startCheckoutAction({ status: "idle" }, form({ billing: "renew" }))).rejects.toThrow("redirect:");
    expect(create.mock.calls[0]).toMatchObject([{ mode: "subscription", line_items: [{ price_data: { unit_amount: 42000, recurring: { interval: "month", interval_count: 3 } } }] }, {}]);
  });

  it("asks a page from before the choice to reload, whatever plan it sends, and charges nothing", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    for (const old of [{ plan: "monthly", months: "1" }, { plan: "upfront", months: "3" }]) {
      const f = form(old);
      f.delete("billing");
      expect(await startCheckoutAction({ status: "idle" }, f)).toEqual({ status: "error", message: "Payment could not start. Reload the page and try again.", errors: {} });
    }
    expect(create).not.toHaveBeenCalled();
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
  });

  describe("returns the unavailable message, logging nothing that was typed", () => {
    const UNAVAILABLE = { status: "error", message: expect.stringMatching(/^Payments are not available/), errors: {} };

    it("when Stripe is not configured", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      configured.mockReturnValue(false);
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(log).not.toHaveBeenCalled();
      expect(await reported()).toEqual([{ what: "checkout", error: "NotConfiguredError" }]);
      expect(create).not.toHaveBeenCalled();
      log.mockRestore();
    });

    it("when there is no origin for Stripe's return links", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "not a url");
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(log).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      log.mockRestore();
    });

    it("when Stripe throws, logging only the error's name and code", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      create.mockRejectedValueOnce(Object.assign(new TypeError("Bad request for avery@example.com"), { code: "api_key_expired" }));
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0]).toEqual(["checkout failed", { error: "TypeError", code: "api_key_expired" }]);
      expect(await reported()).toEqual([{ what: "checkout", error: "TypeError", code: "api_key_expired" }]);
      expect(redirect).not.toHaveBeenCalled();
      log.mockRestore();
    });

    it("when Stripe gives no payment page", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      create.mockResolvedValueOnce({ id: "cs_test_no_url", url: null } as never);
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(await reported()).toEqual([{ what: "checkout", error: "NoPaymentPageError" }]);
    });
  });

  it("asks for another email when Stripe refuses it, without counting that as a failure", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "");
    create.mockRejectedValueOnce(Object.assign(new Error("Invalid email address"), { code: "email_invalid" }));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await startCheckoutAction({ status: "idle" }, form())).toEqual({ status: "error", message: "Fix the highlighted fields.", errors: { email: "Enter a valid email address." } });
    expect(log).not.toHaveBeenCalled();
    expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    expect(await reported()).toEqual([]);
    log.mockRestore();
  });

  describe("BotID", () => {
    const UNAVAILABLE = { status: "error", message: expect.stringMatching(/^Payments are not available/), errors: {} };

    it("lets a human through to Stripe after one check", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      await expect(startCheckoutAction({ status: "idle" }, form())).rejects.toThrow("redirect:");
      expect(checkBotId).toHaveBeenCalledTimes(1);
      expect(create).toHaveBeenCalledTimes(1);
    });

    it("refuses a bot with the usual message before any Stripe call or saved checkout, logging a count only", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      checkBotId.mockResolvedValueOnce({ isHuman: false, isBot: true, isVerifiedBot: false, bypassed: false });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(warn.mock.calls).toEqual([["checkout refused: bot"]]);
      expect(create).not.toHaveBeenCalled();
      expect(await db.select().from(schema.checkouts)).toHaveLength(0);
      warn.mockRestore();
    });

    it("fails closed when the check throws, logging only the error's name", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      checkBotId.mockRejectedValueOnce(new Error("VERCEL_OIDC_TOKEN is not set"));
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(UNAVAILABLE);
      expect(log.mock.calls).toEqual([["checkout bot check failed", { error: "Error" }]]);
      expect(await reported()).toEqual([{ what: "checkout", error: "Error" }]);
      expect(create).not.toHaveBeenCalled();
      expect(await db.select().from(schema.checkouts)).toHaveLength(0);
      log.mockRestore();
    });

    it("is never called for invalid input, the honeypot or the demo", async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      await startCheckoutAction({ status: "idle" }, form({ email: "not an email" }));
      await startCheckoutAction({ status: "idle" }, form({ company_url_2: "x" }));
      vi.stubEnv("DATABASE_URL", "");
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual({ status: "demo" });
      expect(checkBotId).not.toHaveBeenCalled();
    });
  });

  describe("per-address limits", () => {
    const TOO_MANY = { status: "error", message: expect.stringMatching(/^Too many/), errors: {} };
    const BOT = { isHuman: false, isBot: true, isVerifiedBot: false, bypassed: false };
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => warn.mockRestore());

    it("counts posts the bot check refuses: the 31st from one address is refused before the check", async () => {
      checkBotId.mockResolvedValue(BOT);
      for (let i = 0; i < 30; i++) expect(await startCheckoutAction({ status: "idle" }, form())).toMatchObject({ message: expect.stringMatching(/^Payments/) });
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(TOO_MANY);
      expect(checkBotId).toHaveBeenCalledTimes(30);
    });

    it("lets no more than 30 of a burst of concurrent posts from one address reach Stripe", async () => {
      // Each session needs its own id: checkouts keep one per row.
      let n = 0;
      create.mockImplementation(async () => ({ id: `cs_test_burst_${++n}`, url: `https://checkout.stripe.example/c/pay/cs_test_burst_${n}` }));
      let results: PromiseSettledResult<unknown>[];
      try {
        results = await Promise.allSettled(Array.from({ length: 35 }, () => startCheckoutAction({ status: "idle" }, form())));
      } finally {
        create.mockImplementation(async () => ({ id: "cs_test_action", url: "https://checkout.stripe.example/c/pay/cs_test_action" }));
      }
      expect(create).toHaveBeenCalledTimes(30);
      expect(results.filter((r) => r.status === "rejected")).toHaveLength(30); // the redirects to Stripe
      expect(results.filter((r) => r.status === "fulfilled").map((r) => (r as PromiseFulfilledResult<unknown>).value)).toEqual(Array(5).fill(TOO_MANY));
    });

    it("counts an IPv6 address as its /64", async () => {
      checkBotId.mockResolvedValue(BOT);
      ip = "2001:db8:1:2::a";
      for (let i = 0; i < 30; i++) await startCheckoutAction({ status: "idle" }, form());
      ip = "2001:db8:1:2:ffff::b";
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual(TOO_MANY);
      ip = "2001:db8:1:3::a";
      expect(await startCheckoutAction({ status: "idle" }, form())).not.toEqual(TOO_MANY);
    });

    it("never blocks a fresh address, however many others are locked", async () => {
      // More than the old overall caps (300 sent on, 2000 invalid an hour): 31 addresses each locked by 30 posts the
      // bot check refuses, and 60 more each locked by 120 invalid tries.
      checkBotId.mockResolvedValue(BOT);
      for (let i = 0; i < 31; i++) {
        ip = `198.51.100.${i}`;
        for (let j = 0; j < 30; j++) await startCheckoutAction({ status: "idle" }, form());
      }
      for (let i = 0; i < 60; i++) {
        ip = `203.0.113.${i}`;
        for (let j = 0; j < 120; j++) await startCheckoutAction({ status: "idle" }, form({ months: "5" }));
      }
      expect(await startCheckoutAction({ status: "idle" }, form({ months: "5" }))).toEqual(TOO_MANY);
      checkBotId.mockResolvedValue(HUMAN);
      ip = "192.0.2.250";
      await expect(startCheckoutAction({ status: "idle" }, form())).rejects.toThrow("redirect:");
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  describe("while the spots are full", () => {
    beforeEach(async () => {
      vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
      vi.stubEnv("SITE_URL", "");
      await db.delete(schema.clients);
      await db.delete(schema.siteSettings);
      await saveMaxClients(db, 1);
      await db.insert(schema.clients).values({ displayName: "Client Test", email: "client@example.com", timezone: "UTC", status: "active" });
    });
    afterEach(async () => {
      await db.delete(schema.clients);
      await db.delete(schema.siteSettings);
    });

    it("saves a waitlist entry with no Stripe session and sends the visitor to its intake form, whatever the page showed", async () => {
      for (const waitlist of ["1", ""]) {
        await expect(startCheckoutAction({ status: "idle" }, form({ waitlist }))).rejects.toThrow(/^redirect:\/intake\?t=[A-Za-z0-9_-]{43}$/);
      }
      expect(create).not.toHaveBeenCalled();
      expect(checkBotId).toHaveBeenCalledTimes(2);
      // The second post replaced the first, unfinished entry under the same email.
      const rows = await db.select().from(schema.checkouts);
      expect(rows).toEqual([expect.objectContaining({ status: "waitlist", stripeSessionId: null, intakeNeeded: true, amountCents: 42000, waitlistedAt: expect.any(Date) })]);
    });

    it("saves no second entry for an email already queued with its intake, and says they are on the waitlist", async () => {
      await expect(startCheckoutAction({ status: "idle" }, form({ waitlist: "1" }))).rejects.toThrow("redirect:/intake?t=");
      const [row] = await db.select({ id: schema.checkouts.id }).from(schema.checkouts);
      await db.insert(schema.intakes).values({ checkoutId: row.id, formVersion: 1, answers: {}, checkinWeekday: 1, waiverVersion: 1, waiverSha256: "x", signedName: "Avery Test", signedAt: new Date() });
      expect(await startCheckoutAction({ status: "idle" }, form({ email: "AVERY@example.com", waitlist: "1" }))).toEqual({ status: "waitlisted" });
      expect(await db.select({ id: schema.checkouts.id }).from(schema.checkouts)).toHaveLength(1);
      expect(create).not.toHaveBeenCalled();
    });

    it("says the waitlist is full once it holds 50 entries, saving nothing", async () => {
      // Fictional waiters, without their intake: those count too.
      await db.insert(schema.checkouts).values(
        Array.from({ length: 50 }, (_, i) => ({ name: "Waiter Test", email: `waiter${i}@example.com`, phone: "(555) 555-0100", timezone: "UTC", plan: "monthly" as const, months: 1, amountCents: 20000, currency: "USD", status: "waitlist" as const, intakeNeeded: true, waitlistedAt: new Date() })),
      );
      expect(await startCheckoutAction({ status: "idle" }, form({ waitlist: "1" }))).toEqual({ status: "error", message: "The waitlist is full right now. Try again in a few days.", errors: {} });
      expect(await db.select().from(schema.checkouts)).toHaveLength(50);
      expect(create).not.toHaveBeenCalled();
    });

    it("lets a client already taking a spot pay, whatever the email's case", async () => {
      await expect(startCheckoutAction({ status: "idle" }, form({ email: "Client@Example.com", waitlist: "1" }))).rejects.toThrow("redirect:https://checkout.stripe.example/");
      expect(create).toHaveBeenCalledTimes(1);
      expect(await db.select({ status: schema.checkouts.status }).from(schema.checkouts)).toEqual([{ status: "open" }]);
    });

    it("asks such a client how to pay when their page showed the waitlist, and only then opens Stripe", async () => {
      const waiting = { email: "client@example.com", waitlist: "1" };
      expect(await startCheckoutAction({ status: "idle" }, form({ ...waiting, billing: "" }))).toEqual({
        status: "error",
        message: "Fix the highlighted fields.",
        errors: { billing: "Choose Renew automatically or Pay once." },
      });
      // A page from before the choice has no field to show the error on: it reloads.
      const old = form(waiting);
      old.delete("billing");
      expect(await startCheckoutAction({ status: "idle" }, old)).toMatchObject({ message: "Payment could not start. Reload the page and try again.", errors: {} });
      expect(create).not.toHaveBeenCalled();
      expect(await db.select().from(schema.checkouts)).toHaveLength(0);
      await expect(startCheckoutAction({ status: "idle" }, form({ ...waiting, billing: "renew" }))).rejects.toThrow("redirect:https://checkout.stripe.example/");
      expect(create).toHaveBeenCalledTimes(1);
    });

    it("joins the waitlist without a way to pay, from a page of before the choice too", async () => {
      for (const old of [false, true]) {
        const f = form({ waitlist: "1", billing: "", email: `waiter-${old}@example.com` });
        if (old) f.delete("billing");
        await expect(startCheckoutAction({ status: "idle" }, f)).rejects.toThrow("redirect:/intake?t=");
      }
      expect((await db.select().from(schema.checkouts)).map((r) => [r.status, r.plan, r.months])).toEqual([["waitlist", "upfront", 3], ["waitlist", "upfront", 3]]);
    });

    it("says a spot just opened when the page showed the waitlist but the site is no longer full", async () => {
      await saveMaxClients(db, 2);
      expect(await startCheckoutAction({ status: "idle" }, form({ waitlist: "1" }))).toEqual({ status: "error", message: "A spot just opened. Reload the page to pay.", errors: {} });
      expect(create).not.toHaveBeenCalled();
      expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    });

    it("refuses when whether it is full cannot be read", async () => {
      await saveMaxClients(db, 2);
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      await db.execute(sql`alter function site_capacity() rename to site_capacity_away`);
      try {
        expect(await startCheckoutAction({ status: "idle" }, form())).toEqual({ status: "error", message: expect.stringMatching(/^Payments are not available/), errors: {} });
      } finally {
        await db.execute(sql`alter function site_capacity_away() rename to site_capacity`);
        log.mockRestore();
      }
      expect(create).not.toHaveBeenCalled();
      expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    });
  });

  it("refuses on the coach-only copy before any database or Stripe work, even posted to an open path", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("COACH_ONLY", "1");
    try {
      expect(await startCheckoutAction({ status: "idle" }, form())).toEqual({ status: "error", message: expect.stringMatching(/not available/), errors: {} });
      expect(create).not.toHaveBeenCalled();
      expect(configured).not.toHaveBeenCalled();
      expect(await db.select().from(schema.checkouts)).toHaveLength(0);
    } finally {
      vi.stubEnv("COACH_ONLY", "");
    }
  });
});
