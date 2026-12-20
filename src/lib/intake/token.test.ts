import { describe, expect, it } from "vitest";
import { hashIntakeToken, intakeDraftKey, newIntakeToken } from "./token";

describe("intakeDraftKey", () => {
  it("is the same for one link, differs between links, and holds neither the token nor its stored hash", () => {
    const [a, b] = [newIntakeToken(), newIntakeToken()];
    const key = intakeDraftKey(a.token);
    expect(key).toMatch(/^intake-[0-9a-f]{32}$/);
    expect(intakeDraftKey(a.token)).toBe(key);
    expect(intakeDraftKey(b.token)).not.toBe(key);
    expect(key).not.toContain(a.token);
    expect(a.hash).toBe(hashIntakeToken(a.token));
    expect(a.hash).not.toContain(key!.slice("intake-".length));
  });

  it("is null for what cannot be a link's token", () => {
    for (const bad of ["", "short", undefined, 5]) expect(intakeDraftKey(bad)).toBeNull();
  });
});
