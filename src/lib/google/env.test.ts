import { describe, expect, it } from "vitest";
import { coachOrigin, googleRedirectUri, googleStore, oauthClient } from "./env";

describe("googleStore", () => {
  it.each([
    [{}, "disk"],
    [{ GOOGLE_STORE: "" }, "disk"],
    [{ GOOGLE_STORE: "disk" }, "disk"],
    [{ GOOGLE_STORE: "db" }, "db"],
    [{ COACH_ONLY: "1" }, "db"],
    [{ COACH_ONLY: "1", GOOGLE_STORE: "disk" }, "db"],
    [{ COACH_ONLY: "true" }, "disk"],
  ])("%o is %s", (env, want) => {
    expect(googleStore(env)).toBe(want);
  });

  it("refuses any other value, even on the coach copy", () => {
    expect(() => googleStore({ GOOGLE_STORE: "DB" })).toThrow(/GOOGLE_STORE must be/);
    expect(() => googleStore({ GOOGLE_STORE: "files", COACH_ONLY: "1" })).toThrow(/GOOGLE_STORE must be/);
  });
});

describe("COACH_URL and the OAuth client", () => {
  it("takes an https origin, or local http with a port", () => {
    expect(coachOrigin({ COACH_URL: "https://coach.example.test" })).toBe("https://coach.example.test");
    expect(coachOrigin({ COACH_URL: "https://coach.example.test/" })).toBe("https://coach.example.test");
    expect(coachOrigin({ COACH_URL: "http://localhost:3000" })).toBe("http://localhost:3000");
    expect(coachOrigin({ COACH_URL: "http://127.0.0.1:3457" })).toBe("http://127.0.0.1:3457");
    expect(googleRedirectUri({ COACH_URL: "https://coach.example.test" })).toBe("https://coach.example.test/app/settings/google/callback");
  });

  it("refuses anything else, naming the variable only", () => {
    expect(() => coachOrigin({})).toThrow(/COACH_URL is not set/);
    for (const bad of ["http://coach.example.test", "http://localhost", "ftp://x.test", "https://coach.example.test/app", "https://user:pw@example.com", "https://coach.example.test/?a=1", "not a url"]) {
      expect(() => coachOrigin({ COACH_URL: bad }), bad).toThrow(/COACH_URL/);
    }
    expect(() => oauthClient({ GOOGLE_CLIENT_ID: "fake-id" })).toThrow(/^GOOGLE_CLIENT_SECRET is not set/);
    expect(oauthClient({ GOOGLE_CLIENT_ID: "fake-id", GOOGLE_CLIENT_SECRET: "fake-secret" })).toEqual({ clientId: "fake-id", clientSecret: "fake-secret" });
  });
});
