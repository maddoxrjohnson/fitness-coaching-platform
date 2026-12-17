import { DrizzleQueryError } from "drizzle-orm";
import { notFound, redirect } from "next/navigation";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_FAILED, safeAction, safeVoidAction } from "./safe-action";

type State = { status: "idle" | "saved" | "error"; message?: string };

// A failed query as drizzle throws it: its message holds the query's parameters. Fictional details only.
function queryError() {
  const cause = Object.assign(new Error('null value in column "x" violates not-null constraint'), { name: "PostgresError", code: "23502" });
  return new DrizzleQueryError('update "clients" set "display_name" = $1, "notes" = $2', ["Avery Test", "knee injury"], cause);
}

const logged = () => vi.spyOn(console, "error").mockImplementation(() => {});

afterEach(() => vi.restoreAllMocks());

describe("safeAction", () => {
  it("passes a result through untouched", async () => {
    const action = safeAction("saveThing", async (n: number): Promise<State> => ({ status: "saved", message: `saved ${n}` }));
    expect(await action(2)).toEqual({ status: "saved", message: "saved 2" });
  });

  it("returns the generic error state for a failed query, logging only its name and code", async () => {
    const spy = logged();
    const action = safeAction("saveThing", async (): Promise<State> => {
      throw queryError();
    });
    expect(await action()).toEqual({ status: "error", message: ACTION_FAILED });
    expect(spy.mock.calls).toEqual([["saveThing failed", { error: "PostgresError", code: "23502" }]]);
    expect(JSON.stringify(spy.mock.calls)).not.toMatch(/Avery|knee|display_name/);
  });

  it("only wraps a state that has an error status (a type check)", () => {
    // @ts-expect-error: { status: "saved" } has no "error" status to show a failure with.
    safeAction("noErrorState", async (): Promise<{ status: "saved" }> => ({ status: "saved" }));
  });

  it("rethrows Next's redirect and notFound untouched, logging nothing", async () => {
    const spy = logged();
    const redirecting = safeAction("goThere", async (): Promise<State> => redirect("/app"));
    const thrown = await redirecting().catch((e: unknown) => e);
    expect(thrown).toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;/) });
    const missing = safeAction("findThing", async (): Promise<State> => notFound());
    await expect(missing()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_HTTP_ERROR_FALLBACK;404/) });
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("safeVoidAction", () => {
  it("throws a plain error naming the action for a failed query, with no details", async () => {
    const spy = logged();
    const action = safeVoidAction("markThing", async () => {
      throw queryError();
    });
    const thrown = await action().catch((e: unknown) => e);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe("markThing failed");
    expect((thrown as Error).cause).toBeUndefined();
    expect(spy.mock.calls).toEqual([["markThing failed", { error: "PostgresError", code: "23502" }]]);
  });

  it("rethrows a redirect untouched", async () => {
    const spy = logged();
    const action = safeVoidAction("goThere", async () => redirect("/sign-in"));
    await expect(action()).rejects.toMatchObject({ digest: expect.stringMatching(/^NEXT_REDIRECT;replace;\/sign-in;/) });
    expect(spy).not.toHaveBeenCalled();
  });
});
