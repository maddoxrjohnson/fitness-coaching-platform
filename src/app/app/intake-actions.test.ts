import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Each refusal must come before any read or write, so the database stand-in fails the test if it is touched.
const getDb = vi.fn(async () => {
  throw new Error("the refusal should come before any database access");
});
vi.mock("@/db/client", () => ({ getDb }));
const requireCoach = vi.fn(async () => {});
// What requireCoach throws for a signed-out request: Next's redirect error, which the actions' wrapper passes on.
const signedOut = () => Object.assign(new Error("signed out"), { digest: "NEXT_REDIRECT;replace;/sign-in;307;" });
vi.mock("@/lib/auth", () => ({ requireCoach }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { markIntakeReadAction, newIntakeLinkAction } = await import("./intake-actions");

const CLIENT = { clientId: "00000000-0000-4000-8000-000000000001" };

beforeEach(() => {
  getDb.mockClear();
  vi.stubEnv("DATABASE_URL", ""); // no database URL is what makes it the demo
});
afterEach(() => {
  expect(getDb).not.toHaveBeenCalled();
  vi.unstubAllEnvs();
});

describe("intake actions refused before the database", () => {
  it("refuses to make an intake link or mark an intake read", async () => {
    expect(await newIntakeLinkAction(CLIENT.clientId)).toEqual({ status: "error", message: "Intake links cannot be made in the shared demo." });
    expect(await markIntakeReadAction(CLIENT.clientId, "2026-11-15T03:00:00.000Z")).toEqual({
      status: "error",
      message: "Intakes cannot be marked read in the shared demo.",
    });
  });

  it("stops both intake actions at a refused sign-in, before the database", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    vi.stubEnv("SITE_URL", "https://site.example.com");
    requireCoach.mockRejectedValueOnce(signedOut()).mockRejectedValueOnce(signedOut());
    await expect(newIntakeLinkAction(CLIENT.clientId)).rejects.toThrow("signed out");
    await expect(markIntakeReadAction(CLIENT.clientId, "2026-11-15T03:00:00.000Z")).rejects.toThrow("signed out");
  });

  it("makes no intake link without the public site's address, or for a bad client id", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://example.invalid/db");
    const refused = { status: "error", message: "SITE_URL is not set to the public site's https address, so no link can be made." };
    for (const url of ["", "http://site.example.com", "not a url"]) {
      vi.stubEnv("SITE_URL", url);
      expect(await newIntakeLinkAction(CLIENT.clientId)).toEqual(refused);
    }
    vi.stubEnv("SITE_URL", "https://site.example.com");
    expect(await newIntakeLinkAction("not-an-id")).toEqual({ status: "error", message: "That client no longer exists." });
    expect(await markIntakeReadAction("not-an-id", "2026-11-15T03:00:00.000Z")).toEqual({ status: "error", message: "That client no longer exists." });
  });
});
