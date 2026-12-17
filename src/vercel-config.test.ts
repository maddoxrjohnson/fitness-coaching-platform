import { afterEach, describe, expect, it, vi } from "vitest";

// vercel.ts is evaluated once per build with the project's environment, so each case loads it fresh.
async function load(coachOnly: string) {
  vi.stubEnv("COACH_ONLY", coachOnly);
  vi.resetModules();
  return (await import("../vercel")).default;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("vercel.ts", () => {
  it("gives the public project the daily purge cron", async () => {
    for (const off of ["", "0", "true"]) expect((await load(off)).crons).toEqual([{ path: "/api/cron/purge", schedule: "0 9 * * *" }]);
  });

  it("gives the coach project its 15-minute check-in pass and no purge cron, and keeps the shared settings", async () => {
    const config = await load("1");
    expect(config.crons).toEqual([{ path: "/api/cron/coach", schedule: "*/15 * * * *" }]);
    expect(config).toMatchObject({ framework: "nextjs", regions: ["iad1"], fluid: true, git: { deploymentEnabled: { "**": false, dev: true, main: true } } });
  });
});
