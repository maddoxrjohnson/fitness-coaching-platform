import { expect, it, vi } from "vitest";

vi.mock("next/server", () => ({
  after: () => {
    throw new Error("outside a request scope");
  },
}));
vi.mock("../../db/client", () => ({ getDb: vi.fn() }));

const { reportSiteFailure } = await import("./site-failure");

it("never throws, even when nothing can be left for after the response", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  expect(() => reportSiteFailure("checkout", new TypeError("a visitor's details"))).not.toThrow();
  expect(log.mock.calls).toEqual([["site failure not recorded", { what: "checkout", error: "Error" }]]);
  log.mockRestore();
});
