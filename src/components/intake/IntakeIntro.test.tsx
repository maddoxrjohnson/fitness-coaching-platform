import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import IntakeIntro from "./IntakeIntro";

const text = (payment: Parameters<typeof IntakeIntro>[0]["payment"]) =>
  renderToStaticMarkup(<IntakeIntro payment={payment} lastDay="January 6" />).replaceAll("&#x27;", "'").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

describe("the words above the intake form", () => {
  it("tell a payer the payment went through and to keep the link", () => {
    expect(text("paid")).toMatch(/^Your payment went through\. Thanks for signing up\./);
    expect(text("paid")).toContain("Can't finish now? Save this page's link. It brings you back to this form and stops working on January 6.");
  });

  it("never say a bank payment went through while it settles", () => {
    expect(text("settling")).toContain("Your bank payment is on its way");
    expect(text("settling")).not.toContain("went through");
    expect(text("settling")).toContain("Save this page's link.");
  });

  it("say on the waitlist that no payment was taken, and nothing of one", () => {
    expect(text("waitlist")).toBe("My spots are full, so this puts you on the waitlist. No payment was taken. Fill this out so I can get you started as soon as a spot opens.");
  });
});
