import { describe, expect, it } from "vitest";
import { GoogleTokenExpired } from "../sheets/google-api";
import type { AlertItem } from "./collect";
import { GMAIL_SEND_URL, alertEmail, alertErrorText, alertMime, sendAlertEmail, testAlertEmail, validAddress } from "./send";

// Made-up addresses on the reserved example domain only.
const FROM = "coach.inbox@example.com";
const DATE = new Date("2026-11-24T12:00:00Z");

/** Splits Gmail's raw value back into headers and the decoded body. */
function decode(raw: string) {
  expect(raw).toMatch(/^[A-Za-z0-9_-]+$/); // base64url, no padding
  const text = Buffer.from(raw, "base64url").toString("utf8");
  const [head, body] = text.split("\r\n\r\n");
  return { text, headers: head.split("\r\n"), body: Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8") };
}

describe("alertMime", () => {
  it("is a plain-text message from the address to itself, with the body in base64", () => {
    const m = decode(alertMime({ from: FROM, subject: "777 coach: 2 new things", body: "Line one, café\nLine two", date: DATE }));
    expect(m.headers).toEqual([
      `From: ${FROM}`,
      `To: ${FROM}`,
      "Subject: 777 coach: 2 new things",
      "Date: Tue, 24 Nov 2026 12:00:00 +0000",
      "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: base64",
    ]);
    expect(m.body).toBe("Line one, café\r\nLine two");
    // Body lines are wrapped at 76 characters.
    const long = decode(alertMime({ from: FROM, subject: "s", body: "x".repeat(500), date: DATE }));
    expect(long.text.split("\r\n\r\n")[1].split("\r\n").every((l) => l.length <= 76)).toBe(true);
    expect(long.body).toBe("x".repeat(500));
  });

  it("keeps a line break in the body out of the headers", () => {
    const m = decode(alertMime({ from: FROM, subject: "s", body: "Name\r\nBcc: someone@example.com", date: DATE }));
    expect(m.headers.some((h) => h.startsWith("Bcc"))).toBe(false);
    expect(m.text).not.toContain("Bcc");
  });

  it("refuses an address with a line break or not shaped like one, and a subject that is not one plain line", () => {
    for (const bad of [`${FROM}\r\nBcc: x@example.com`, `${FROM}\n`, "no-at-sign", "a b@example.com", "<x@example.com>", "x@localhost", ""]) {
      expect(validAddress(bad), bad).toBe(false);
      expect(() => alertMime({ from: bad, subject: "s", body: "b", date: DATE }), bad).toThrow("cannot be used to send alerts");
    }
    expect(validAddress(FROM)).toBe(true);
    expect(() => alertMime({ from: FROM, subject: "a\r\nBcc: x@example.com", body: "b", date: DATE })).toThrow("one line");
    expect(() => alertMime({ from: FROM, subject: "café", body: "b", date: DATE })).toThrow("one line");
  });
});

describe("alertEmail", () => {
  const item = (over: Partial<AlertItem>): AlertItem => ({ key: "k", kind: "payment", clientId: null, name: null, what: "something", link: "/app", day: null, at: DATE, ...over });

  it("gives one line per item with the date, name, what happened and a link, and a footer", () => {
    const e = alertEmail(
      [
        item({ kind: "checkin", name: "Jordan Fictional", what: "missed their check-in", link: "/app?client=c1", day: "2026-11-23", at: null }),
        item({ name: "Riley\r\nExample", what: "new paid client", link: "/app?client=c2#billing" }),
      ],
      "https://coach.example.test",
      "UTC",
    );
    expect(e.subject).toBe("777 coach: 2 new things");
    expect(e.body.split("\n")).toEqual([
      "Mon 23 Nov  Jordan Fictional: missed their check-in  https://coach.example.test/app?client=c1",
      "Tue 24 Nov  Riley Example: new paid client  https://coach.example.test/app?client=c2#billing",
      "",
      "--",
      "Sent by the 777 coach dashboard to itself, from the connected Google account.",
      "Settings: https://coach.example.test/app/settings",
    ]);
    expect(alertEmail([item({})], "https://coach.example.test", "UTC").subject).toBe("777 coach: 1 new thing");
  });

  it("names a client due for deletion with a link to their Delete this person", () => {
    const e = alertEmail(
      [item({ kind: "retention", name: "Jordan Fictional", what: "due for deletion, coaching ended 1 Nov 2025", link: "/app/clients/c1/checkins/settings#delete" })],
      "https://coach.example.test",
      "UTC",
    );
    expect(e.body.split("\n")[0]).toBe(
      "Tue 24 Nov  Jordan Fictional: due for deletion, coaching ended 1 Nov 2025  https://coach.example.test/app/clients/c1/checkins/settings#delete",
    );
  });

  it("turns bidirectional controls in a name into spaces, so a name cannot reorder its line or the link", () => {
    const controls = ["\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"];
    for (const c of controls) {
      const e = alertEmail([item({ kind: "question", name: `Riley${c}Example${c}`, what: "asked a question", link: "/app/questions" })], "https://coach.example.test", "UTC");
      expect(e.body.split("\n")[0], `U+${c.codePointAt(0)?.toString(16)}`).toBe("Tue 24 Nov  Riley Example: asked a question  https://coach.example.test/app/questions");
    }
  });

  it("turns C1 controls, separators and invisible format characters into spaces, so a name cannot start a fake line", () => {
    const chars = ["\u0085", "\u0080", "\u009f", "\u2028", "\u2029", "\ufeff", "\u200b", "\u200c", "\u200d", "\u2060", "\u061c", "\u00ad"];
    for (const c of chars) {
      const e = alertEmail([item({ kind: "question", name: `Riley${c}${c}Example${c}`, what: "asked a question", link: "/app/questions" })], "https://coach.example.test", "UTC");
      expect(e.body.split("\n")[0], `U+${c.codePointAt(0)?.toString(16)}`).toBe("Tue 24 Nov  Riley Example: asked a question  https://coach.example.test/app/questions");
    }
    const spoof = alertEmail([item({ kind: "question", name: "Bob\u0085Mon 21 Dec  new paid client", what: "asked a question", link: "/app/questions" })], "https://coach.example.test", "UTC");
    expect(spoof.body.split("\n")[0]).toBe("Tue 24 Nov  Bob Mon 21 Dec  new paid client: asked a question  https://coach.example.test/app/questions");
  });

  it("breaks a web address in a name, so a visitor cannot put a link in the coach's mail", () => {
    const line = (name: string) => alertEmail([item({ kind: "question", name, what: "asked a question", link: "/app/questions" })], "https://coach.example.test", "UTC").body.split("\n")[0];
    expect(line("Sign in at https://evil.example/app")).toBe("Tue 24 Nov  Sign in at https: //evil. example/app: asked a question  https://coach.example.test/app/questions");
    expect(line("www.evil\u3002example")).toContain("www. evil\u3002 example: ");
    expect(line("J. Test Jr.")).toContain("J. Test Jr.: ");
    // Dot look-alikes (one dot leader, small full stop), and a dot hidden behind U+FEFF.
    expect(line("evil\u2024example\u2024com")).toContain("evil\u2024 example\u2024 com: ");
    expect(line("evil\ufe52example")).toContain("evil\ufe52 example: ");
    expect(line("evil.\ufeffexample")).toContain("evil. example: ");
  });

  it("has a fixed test message", () => {
    expect(testAlertEmail().subject).toBe("777 coach: test alert");
  });
});

describe("sendAlertEmail", () => {
  it("posts the raw message with the token, and refuses a bad address before asking for one", async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchOk = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    await sendAlertEmail({ accessToken: async () => "token-0001", from: FROM, subject: "777 coach: test alert", body: "Hello", fetch: fetchOk, now: DATE });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GMAIL_SEND_URL);
    expect(calls[0].init.method).toBe("POST");
    expect((calls[0].init.headers as Record<string, string>).authorization).toBe("Bearer token-0001");
    const { raw } = JSON.parse(calls[0].init.body as string) as { raw: string };
    expect(decode(raw).headers).toContain(`To: ${FROM}`);

    let asked = false;
    await expect(
      sendAlertEmail({ accessToken: async () => ((asked = true), "t"), from: "x\n@example.com", subject: "s", body: "b", fetch: fetchOk }),
    ).rejects.toThrow("cannot be used");
    expect(asked).toBe(false);
  });

  it("throws Gmail's status only on a refused send", async () => {
    const fetchNo = (async () =>
      new Response(JSON.stringify({ error: { status: "PERMISSION_DENIED", message: "details about coach.inbox@example.com" } }), { status: 403 })) as unknown as typeof fetch;
    const err = await sendAlertEmail({ accessToken: async () => "t", from: FROM, subject: "s", body: "b", fetch: fetchNo }).catch((e: Error) => e);
    expect((err as Error).message).toBe("Gmail refused the alert (403 PERMISSION_DENIED).");
    expect(alertErrorText(err)).toBe("Gmail refused the alert (403 PERMISSION_DENIED)");
    expect(alertErrorText(new GoogleTokenExpired("db"))).toBe("Google needs reconnecting");
  });
});
