import { describe, expect, it } from "vitest";
import { pressSend, suggestedEmail } from "./email-typo";

// Domains only: the source holds no address that could be a real person's (legal-pages.test.tsx).
const at = (domain: string, name = "ann") => `${name}@${domain}`;

describe("suggestedEmail", () => {
  it.each([
    ["gmial.con", "gmail.com"],
    ["gmal.com", "gmail.com"],
    ["gmail.co", "gmail.com"],
    ["gmaill.com", "gmail.com"],
    ["yaho.com", "yahoo.com"],
    ["hotmial.com", "hotmail.com"],
    ["outlok.com", "outlook.com"],
    ["iclould.com", "icloud.com"],
    ["icloud.cmo", "icloud.com"],
    ["example.con", "example.com"],
    ["mail.con", "mail.com"],
  ])("reads %s as %s", (typed, meant) => {
    expect(suggestedEmail(at(typed))).toBe(at(meant));
  });

  it("keeps the name as typed, whatever the domain's letter case or the spaces around", () => {
    expect(suggestedEmail(` ${at("Gmal.COM", "Ann.Lee+x")} `)).toBe(at("gmail.com", "Ann.Lee+x"));
  });

  it.each([
    "gmail.com", "GMAIL.com", "ymail.com", "mail.com", "email.com", "cloud.com", "googlemail.com", "yahoo.ca", "yahoo.co.uk", "hotmail.fr",
    "outlook.de", "aol.com", "me.com", "live.com", "proton.me", "example.edu", "example.co", "gmail", "",
  ])("leaves %s alone", (domain) => {
    expect(suggestedEmail(at(domain))).toBeNull();
  });
});

describe("pressSend", () => {
  const slip = at("gmial.com");

  it("sends an address with nothing to ask about", () => {
    expect(pressSend(at("gmail.com"), null, 1000)).toBe("send");
    expect(pressSend("not an address", null, 1000)).toBe("send");
  });

  it("holds a likely slip once, ignores the rest of a double press, then sends it as typed", () => {
    expect(pressSend(slip, null, 1000)).toBe("hold");
    const held = { email: slip, at: 1000 };
    expect(pressSend(slip, held, 1200)).toBe("ignore");
    expect(pressSend(slip, held, 1500)).toBe("send");
  });

  it("asks again about another slip, and sends the corrected address at once", () => {
    const held = { email: slip, at: 1000 };
    expect(pressSend(at("gmal.com"), held, 1100)).toBe("hold");
    expect(pressSend(at("gmail.com"), held, 1100)).toBe("send");
  });
});
