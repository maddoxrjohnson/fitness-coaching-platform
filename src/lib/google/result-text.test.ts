import { describe, expect, it } from "vitest";
import { OUTCOMES } from "./connect";
import { connectResultText } from "./result-text";

describe("connectResultText", () => {
  it("has a fixed sentence for every outcome, and nothing for anything else", () => {
    for (const code of OUTCOMES) expect(connectResultText(code, undefined)?.text).toMatch(/\.$/);
    expect(connectResultText("connected", undefined)).toEqual({ text: "Google is connected.", error: false });
    expect(connectResultText("wrong_account", undefined)!.error).toBe(true);
    for (const bad of [undefined, "", "<script>", ["connected"], "Connected"]) expect(connectResultText(bad, undefined)).toBeNull();
  });

  it("names missing scopes from the fixed set only", () => {
    expect(connectResultText("missing_scope", "drive.gmail_send.evil<b>")!.text).toMatch(/Not allowed: Drive, sending email\.$/);
    expect(connectResultText("missing_scope", "<b>")!.text).not.toMatch(/Not allowed|<b>/);
  });
});
