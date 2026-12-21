import { describe, expect, it } from "vitest";
import {
  ExportParseError,
  MAX_ATTACHMENTS,
  MAX_MESSAGES,
  MAX_SENDERS,
  alignToStored,
  attachmentKey,
  attachmentKind,
  parseExport,
  wallTimeInstants,
} from "./export-parse";

// Fake exports only. WhatsApp writes U+200E before attachments and system text, and U+202F before AM/PM.
const LRM = "‎";
const NNBSP = " ";
const NY = { phoneTimeZone: "America/New_York" };

const ios = [
  `${LRM}[10/26/26, 8:00:00${NNBSP}AM] Jordan Test: ${LRM}Messages and calls are end-to-end encrypted.`,
  `[10/26/26, 8:01:15${NNBSP}AM] Jordan Test: ${LRM}<attached: 00000001-PHOTO-2026-10-26-08-01-15.jpg>`,
  `[10/26/26, 8:01:20${NNBSP}AM] Jordan Test: Weight: 180.4`,
  `Sleep: 7`,
  ``,
  `Notes: tired legs`,
  `[10/26/26, 9:15:00${NNBSP}AM] Coach Demo: Thanks, looks good ${LRM}<This message was edited>`,
  `[10/26/26, 9:16:00${NNBSP}AM] +1 (555) 010-0000: ${LRM}image omitted`,
  `[10/26/26, 12:00:00${NNBSP}PM] Jordan Test: ${LRM}<attached: 00000002-VIDEO-2026-10-26-12-00-00.mp4>`,
  `[10/26/26, 12:30:00${NNBSP}AM] Jordan Test: late night`,
].join("\n");

const android = [
  `10/26/26, 8:00 AM - Messages and calls are end-to-end encrypted. Tap to learn more.`,
  `10/26/26, 8:01 AM - Jordan Test: IMG-20261026-WA0001.jpg (file attached)`,
  `front pose`,
  `10/26/26, 8:02 AM - Jordan Test: <Media omitted>`,
  `10/26/26, 8:03 AM - Coach Demo: Got it: thanks`,
].join("\r\n");

describe("parseExport: iPhone", () => {
  const p = parseExport(ios, NY);

  it("reads every message, its sender and its phone-local time", () => {
    expect(p.format).toBe("ios");
    expect(p.messages.map((m) => m.line)).toEqual([1, 2, 3, 7, 8, 9, 10]);
    expect(p.senders).toEqual(["Jordan Test", "Coach Demo", "+1 (555) 010-0000"]);
    expect(p.messages[1].wallTime).toBe("2026-10-26T08:01:15");
    expect(p.messages[1].at.toISOString()).toBe("2026-10-26T12:01:15.000Z");
    expect(p.messages[6].wallTime).toBe("2026-10-26T00:30:00");
  });

  it("joins continuation lines, blank lines included", () => {
    expect(p.messages[2].text).toBe("Weight: 180.4\nSleep: 7\n\nNotes: tired legs");
    expect(p.messages[2].attachment).toBeNull();
  });

  it("reads attachments and strips WhatsApp's marks", () => {
    expect(p.messages[0].text).toBe("Messages and calls are end-to-end encrypted.");
    expect(p.messages[1].attachment).toEqual({ name: "00000001-PHOTO-2026-10-26-08-01-15.jpg", kind: "photo" });
    expect(p.messages[1].text).toBe("");
    expect(p.messages[5].attachment?.kind).toBe("video");
  });

  it("marks edited messages and omitted media", () => {
    expect(p.messages[3]).toMatchObject({ text: "Thanks, looks good", edited: true });
    expect(p.messages[4]).toMatchObject({ text: "", mediaOmitted: "photo", attachment: null });
  });

  it("flags a message earlier than the one before it", () => {
    expect(p.messages[6].timeFlag).toBe("out_of_order");
    expect(p.messages[5].timeFlag).toBeNull();
    expect(p.lastMessageAt?.toISOString()).toBe("2026-10-26T16:00:00.000Z"); // the latest, not the last line
  });
});

describe("parseExport: Android", () => {
  const p = parseExport(android, NY);

  it("reads minute times, system lines and attachments with captions", () => {
    expect(p.format).toBe("android");
    expect(p.messages).toHaveLength(4);
    expect(p.messages[0]).toMatchObject({ sender: null, wallTime: "2026-10-26T08:00:00" });
    expect(p.messages[1]).toMatchObject({
      sender: "Jordan Test",
      attachment: { name: "IMG-20261026-WA0001.jpg", kind: "photo" },
      text: "front pose",
    });
    expect(p.messages[2]).toMatchObject({ mediaOmitted: "other", text: "" });
    expect(p.messages[3]).toMatchObject({ sender: "Coach Demo", text: "Got it: thanks" });
    expect(p.senders).toEqual(["Jordan Test", "Coach Demo"]);
  });
});

describe("parseExport: line and paragraph separators", () => {
  // Lines are split on "\n" only; U+2028 and U+2029 inside a message's first line are part of its text.
  const LS = "\u2028";
  const PS = "\u2029";

  it("reads an iPhone header whose text holds one as its own message", () => {
    const p = parseExport(
      [
        `[10/26/26, 8:00:00${NNBSP}AM] Coach Demo: Morning`,
        `[10/26/26, 8:01:00${NNBSP}AM] Jordan Test: Weight${LS}180.4${PS}done`,
      ].join("\n"),
      NY,
    );
    expect(p.messages).toHaveLength(2);
    expect(p.messages[0]).toMatchObject({ sender: "Coach Demo", text: "Morning" });
    expect(p.messages[1]).toMatchObject({ sender: "Jordan Test", text: `Weight${LS}180.4${PS}done`, line: 2 });
  });

  it("reads an Android header whose text holds one as its own message", () => {
    const p = parseExport(
      [`10/26/26, 8:00 AM - Coach Demo: Morning`, `10/26/26, 8:01 AM - Jordan Test: Weight${LS}180.4${PS}done`].join("\n"),
      NY,
    );
    expect(p.messages).toHaveLength(2);
    expect(p.messages[0]).toMatchObject({ sender: "Coach Demo", text: "Morning" });
    expect(p.messages[1]).toMatchObject({ sender: "Jordan Test", text: `Weight${LS}180.4${PS}done`, line: 2 });
  });

  it("does not end an Android attachment line at one", () => {
    const p = parseExport(
      [`10/26/26, 8:01 AM - Jordan Test: IMG-20261026-WA0001.jpg (file attached)${LS}front pose`, `10/26/26, 8:02 AM - Jordan Test: IMG-20261026-WA0002.jpg (file attached)`, `side${LS}pose`].join("\n"),
      NY,
    );
    expect(p.messages[0]).toMatchObject({ attachment: null, text: `IMG-20261026-WA0001.jpg (file attached)${LS}front pose` });
    expect(p.messages[1]).toMatchObject({ attachment: { name: "IMG-20261026-WA0002.jpg", kind: "photo" }, text: `side${LS}pose` });
  });
});

describe("parseExport: date and time formats", () => {
  it("reads 24-hour times and four-digit years", () => {
    const p = parseExport("[26/10/2026, 18:05:09] Jordan Test: hi", { ...NY, dateOrder: "DMY" });
    expect(p.messages[0].wallTime).toBe("2026-10-26T18:05:09");
  });

  it("reads 12 AM and 12 PM", () => {
    const p = parseExport("[10/26/26, 12:05:00 AM] A: x\n[10/26/26, 12:05:00 PM] A: y", NY);
    expect(p.messages.map((m) => m.wallTime)).toEqual(["2026-10-26T00:05:00", "2026-10-26T12:05:00"]);
  });

  it("reads a.m./p.m. and a no-break space before them", () => {
    const p = parseExport("[10/26/26, 8:00:00\u00A0a.m.] A: x\n[10/26/26, 8:00:00 p.m.] A: y", NY);
    expect(p.messages.map((m) => m.wallTime)).toEqual(["2026-10-26T08:00:00", "2026-10-26T20:00:00"]);
  });

  it("keeps a pasted header-like line as text, flagging one with an impossible date", () => {
    const p = parseExport(
      [
        "[10/26/26, 8:00:00 AM] A: look what they sent",
        "[26/10/26, 08:00:00] B: other shape, plain text",
        "[26/10/26, 8:00:00 AM] B: same shape, impossible date",
        "[10/26/26, 8:05:00 AM] A: done",
      ].join("\n"),
      NY,
    );
    expect(p.messages.map((m) => m.line)).toEqual([1, 4]);
    expect(p.messages[0].text).toContain("other shape, plain text\n[26/10/26, 8:00:00 AM] B: same shape");
    expect(p.doubtfulLines).toEqual([3]);
  });

  it("refuses a date that does not fit the date order", () => {
    expect(() => parseExport("[26/10/26, 8:00:00 AM] A: x", NY)).toThrow(/date order \(MDY\)/);
    expect(() => parseExport("[2/30/26, 8:00:00 AM] A: x", NY)).toThrow(ExportParseError);
  });

  it("refuses a wrong date order even when the first dates read both ways", () => {
    const dmy = "[05/10/26, 08:00:00] A: x\n[06/10/26, 08:00:00] A: y\n[26/10/26, 08:00:00] A: z";
    expect(() => parseExport(dmy, NY)).toThrow(/date order \(MDY\)/);
    expect(parseExport(dmy, { ...NY, dateOrder: "DMY" }).messages).toHaveLength(3);
  });

  it("refuses text that is not an export", () => {
    expect(() => parseExport("hello\n[10/26/26, 8:00:00 AM] A: x", NY)).toThrow(/line 1/);
    expect(() => parseExport("", NY)).toThrow(/no messages/);
    expect(() => parseExport("just some notes", NY)).toThrow(ExportParseError);
  });

  it("ignores a byte-order mark and blank lines before the first message", () => {
    const p = parseExport("﻿\n[10/26/26, 8:00:00 AM] A: x\n", NY);
    expect(p.messages).toHaveLength(1);
    expect(p.messages[0].line).toBe(2);
  });
});

describe("parseExport: clock changes (New York, 2026)", () => {
  it("finds two instants in the repeated hour, none in the skipped one", () => {
    expect(wallTimeInstants(Date.UTC(2026, 10, 1, 1, 30), "America/New_York").map((d) => d.toISOString())).toEqual([
      "2026-11-01T05:30:00.000Z",
      "2026-11-01T06:30:00.000Z",
    ]);
    expect(wallTimeInstants(Date.UTC(2026, 2, 8, 2, 30), "America/New_York")).toEqual([]);
    expect(wallTimeInstants(Date.UTC(2026, 2, 8, 3, 30), "America/New_York")).toHaveLength(1);
  });

  it("resolves the repeated hour from the messages on both sides", () => {
    const p = parseExport(
      [
        "[11/1/26, 12:59:00 AM] A: a",
        "[11/1/26, 1:10:00 AM] A: b", // before c, so first pass
        "[11/1/26, 1:50:00 AM] A: c", // before d, so first pass
        "[11/1/26, 1:05:00 AM] A: d", // after c, so second pass
        "[11/1/26, 1:20:00 AM] A: e", // after d, so second pass
        "[11/1/26, 2:10:00 AM] A: f",
      ].join("\n"),
      NY,
    );
    expect(p.messages.map((m) => [m.at.toISOString(), m.timeFlag])).toEqual([
      ["2026-11-01T04:59:00.000Z", null],
      ["2026-11-01T05:10:00.000Z", null],
      ["2026-11-01T05:50:00.000Z", null],
      ["2026-11-01T06:05:00.000Z", null],
      ["2026-11-01T06:20:00.000Z", null],
      ["2026-11-01T07:10:00.000Z", null],
    ]);
  });

  it("flags a repeated-hour time that order cannot settle, using the earlier pass", () => {
    const p = parseExport(["[11/1/26, 12:59:00 AM] A: a", "[11/1/26, 1:10:00 AM] A: b", "[11/1/26, 2:10:00 AM] A: c"].join("\n"), NY);
    expect(p.messages[1]).toMatchObject({ timeFlag: "repeated_hour" });
    expect(p.messages[1].at.toISOString()).toBe("2026-11-01T05:10:00.000Z");
    // The last message has no later bound.
    const q = parseExport(["[11/1/26, 12:59:00 AM] A: a", "[11/1/26, 1:10:00 AM] A: b"].join("\n"), NY);
    expect(q.messages[1].timeFlag).toBe("repeated_hour");
  });

  it("settles an earlier repeated-hour time from a later one", () => {
    const p = parseExport(["[11/1/26, 1:50:00 AM] A: a", "[11/1/26, 1:10:00 AM] A: b"].join("\n"), NY);
    expect(p.messages.map((m) => [m.at.toISOString(), m.timeFlag])).toEqual([
      ["2026-11-01T05:50:00.000Z", null],
      ["2026-11-01T06:10:00.000Z", null],
    ]);
  });

  it("flags a repeated-hour time next to an out-of-order message", () => {
    const p = parseExport(["[11/1/26, 3:00:00 AM] A: a", "[11/1/26, 1:10:00 AM] A: b"].join("\n"), NY);
    expect(p.messages.map((m) => m.timeFlag)).toEqual([null, "repeated_hour"]);
  });

  it("flags a time that does not exist and reads it as just after the jump", () => {
    const p = parseExport("[3/8/26, 2:30:00 AM] A: a", NY);
    expect(p.messages[0]).toMatchObject({ timeFlag: "skipped_hour" });
    expect(p.messages[0].at.toISOString()).toBe("2026-03-08T07:30:00.000Z");
  });

  it("uses the phone's zone, not the client's", () => {
    const p = parseExport("[10/26/26, 8:00:00 AM] A: a", { phoneTimeZone: "Europe/London" });
    expect(p.messages[0].at.toISOString()).toBe("2026-10-26T08:00:00.000Z");
  });
});

describe("fingerprints", () => {
  const first = parseExport(
    [
      "[10/26/26, 8:01:15 AM] Jordan Test: <attached: 00000001-PHOTO-2026-10-26-08-01-15.jpg>",
      "[10/26/26, 8:01:20 AM] Jordan Test: ok",
      "[10/26/26, 8:01:20 AM] Jordan Test: ok",
    ].join("\n"),
    NY,
  );
  const later = parseExport(
    [
      "[10/20/26, 7:00:00 AM] Jordan Test: <attached: 00000001-PHOTO-2026-10-20-07-00-00.jpg>",
      "[10/26/26, 8:01:15 AM] Jordan Test: <attached: 00000002-PHOTO-2026-10-26-08-01-15.jpg>",
      "[10/26/26, 8:01:20 AM] Jordan Test: ok",
      "[10/26/26, 8:01:20 AM] Jordan Test: ok",
      "[10/26/26, 8:01:20 AM] Jordan Test: ok",
      "[10/26/26, 8:01:20 AM] Coach Demo: ok",
    ].join("\n"),
    NY,
  );

  it("stay the same in an overlapping export, even when iPhone renumbers attachments", () => {
    const a = first.messages.map((m) => m.fingerprint);
    const b = later.messages.map((m) => m.fingerprint);
    expect(b.slice(1, 4)).toEqual(a);
  });

  it("tell apart identical messages in the same second, and different senders", () => {
    const b = later.messages.map((m) => m.fingerprint);
    expect(new Set(b).size).toBe(b.length);
  });

  it("match an export made with the phone in another zone", () => {
    // 8:01:20 AM in New York is 5:01:20 AM in Los Angeles.
    const travelling = parseExport("[10/26/26, 5:01:20 AM] Jordan Test: ok", { phoneTimeZone: "America/Los_Angeles" });
    expect(travelling.messages[0].fingerprint).toBe(first.messages[1].fingerprint);
  });

  it("survive the client editing a message between exports", () => {
    const edited = parseExport("[10/26/26, 8:01:20 AM] Jordan Test: ok, 180.2 <This message was edited>", NY);
    expect(edited.messages[0]).toMatchObject({ text: "ok, 180.2", edited: true });
    expect(edited.messages[0].fingerprint).toBe(first.messages[1].fingerprint);
  });
});

describe("alignToStored", () => {
  // Lines as [time on 10/26/26 (h:mm:ss AM), sender, body]; the photo names keep their own time, as WhatsApp's do.
  type Line = [string, string, string];
  const text = (lines: readonly Line[]) => lines.map(([t, who, body]) => `[10/26/26, ${t} AM] ${who}: ${body}`).join("\n");
  const shifted = (lines: readonly Line[], seconds: number): Line[] =>
    lines.map(([t, who, body]) => {
      const [h, m, sec] = t.split(":").map(Number);
      const total = h * 3600 + m * 60 + sec + seconds;
      const pad = (n: number) => String(n).padStart(2, "0");
      return [`${Math.floor(total / 3600)}:${pad(Math.floor(total / 60) % 60)}:${pad(total % 60)}`, who, body];
    });
  const photo = (seq: number, time: string) => `<attached: ${String(seq).padStart(8, "0")}-PHOTO-2026-10-26-${time}.jpg>`;
  const base: Line[] = [
    ["8:00:00", "Jordan Test", photo(1, "08-00-00")],
    ["8:00:00", "Jordan Test", photo(2, "08-00-00")],
    ["8:00:00", "Jordan Test", photo(3, "08-00-00")],
    ["8:00:10", "Jordan Test", "Weight: 180.4"],
    ["8:00:11", "Jordan Test", "Sleep: 7"],
    ["8:00:11", "Jordan Test", "Notes: fine"],
    ["8:05:00", "Coach Demo", "Thanks"],
  ];
  const storeOf = (p: ReturnType<typeof parseExport>, only?: (i: number) => boolean) =>
    new Map(p.messages.filter((_, i) => !only || only(i)).map((m) => [m.fingerprint, m.text]));
  const original = parseExport(text(base), NY);
  const stored = storeOf(original);
  const fps = (p: ReturnType<typeof parseExport>) => p.messages.map((m) => m.fingerprint);

  it("is the identity when nothing is shifted or nothing is stored", () => {
    expect(alignToStored(original, stored)).toEqual(original);
    const moved = parseExport(text(shifted(base, -1)), NY);
    expect(alignToStored(moved, new Map())).toEqual(moved);
    expect(alignToStored(moved, new Map([["unrelated", ""]]))).toEqual(moved);
  });

  it("realigns a whole export a second earlier or later: bursts, texts a second apart, a text and another in one second", () => {
    for (const s of [-1, 1]) {
      const moved = parseExport(text(shifted(base, s)), NY);
      expect(fps(moved)).not.toEqual(fps(original));
      const aligned = alignToStored(moved, stored);
      expect(aligned.messages.map((m) => [m.text, m.fingerprint, m.at])).toEqual(original.messages.map((m) => [m.text, m.fingerprint, m.at]));
      expect(aligned.messages.map((m) => m.wallTime)).toEqual(moved.messages.map((m) => m.wallTime));
      expect(aligned.lastMessageAt).toEqual(original.lastMessageAt);
    }
  });

  it("realigns an export where only some times moved", () => {
    const apart: Line[] = [
      ["8:00:00", "Jordan Test", photo(1, "08-00-00")],
      ["8:00:20", "Jordan Test", photo(2, "08-00-20")],
      ["8:01:00", "Jordan Test", "Weight: 180.4"],
      ["8:02:00", "Jordan Test", "Sleep: 7"],
      ["8:03:00", "Jordan Test", photo(3, "08-03-00")],
    ];
    const first = parseExport(text(apart), NY);
    const lines = apart.map((l, i) => (i % 2 === 0 ? shifted([l], -1)[0] : l));
    const aligned = alignToStored(parseExport(text(lines), NY), storeOf(first));
    expect(aligned.messages.map((m) => [m.text, m.fingerprint, m.at])).toEqual(first.messages.map((m) => [m.text, m.fingerprint, m.at]));

    // Photos unshifted, so the reading as written leads; stored "A" (8:00:10) now reads 8:00:09 and a new "B" reads
    // 8:00:10: A keeps its row and B gets one of its own.
    const stay: Line[] = [
      ["8:00:00", "Jordan Test", photo(1, "08-00-00")],
      ["8:00:05", "Jordan Test", photo(2, "08-00-05")],
      ["8:00:10", "Jordan Test", "A"],
    ];
    const had = parseExport(text(stay), NY);
    const now = alignToStored(parseExport(text([stay[0], stay[1], ["8:00:09", "Jordan Test", "A"], ["8:00:10", "Jordan Test", "B"]]), NY), storeOf(had));
    expect(now.messages[2]).toMatchObject({ text: "A", fingerprint: had.messages[2].fingerprint, at: had.messages[2].at });
    expect(storeOf(had).has(now.messages[3].fingerprint)).toBe(false);
  });

  it("still hands an edited text its row under a whole-export shift", () => {
    const lines: Line[] = [
      ["8:00:00", "Jordan Test", photo(1, "08-00-00")],
      ["8:00:10", "Jordan Test", "Weight: 180.4"],
    ];
    const had = parseExport(text(lines), NY);
    const edited = shifted([lines[0], ["8:00:10", "Jordan Test", "Weight: 180.6"]], -1);
    expect(fps(alignToStored(parseExport(text(edited), NY), storeOf(had)))).toEqual(fps(had));
  });

  it("keeps a burst's counts when its first message was never stored (an HD pair's small copy)", () => {
    const pair: Line[] = [
      ["9:00:00", "Jordan Test", photo(1, "09-00-00")],
      ["9:00:00", "Jordan Test", photo(2, "09-00-00")],
    ];
    const first = parseExport(text(pair), NY);
    const fullOnly = storeOf(first, (i) => i === 1);
    const aligned = alignToStored(parseExport(text(shifted(pair, -1)), NY), fullOnly);
    expect(fps(aligned)[1]).toBe(fps(first)[1]);
    expect(fps(aligned)[0]).not.toBe(fps(first)[1]);
  });

  it("never hands a new text a stored row whose text differs, in an unshifted export", () => {
    const lines: Line[] = [
      ["9:05:00", "Jordan Test", photo(1, "09-05-00")],
      ["9:05:09", "Jordan Test", "here it is"],
      ["9:05:10", "Jordan Test", "Weight: 181"],
    ];
    const p = parseExport(text(lines), NY);
    const withoutNew = storeOf(p, (i) => i !== 1);
    expect(alignToStored(p, withoutNew)).toEqual(p);
  });

  it("keeps a new message's own fingerprint and time, and counts on past one another message took", () => {
    const later: Line[] = [...shifted(base, -1), ["9:00:00", "Jordan Test", photo(4, "09-00-00")]];
    const moved = parseExport(text(later), NY);
    const aligned = alignToStored(moved, stored);
    expect(fps(aligned).slice(0, -1)).toEqual(fps(original));
    expect(aligned.messages.at(-1)).toEqual(moved.messages.at(-1));

    // "Weight" moved a second early onto 8:00:09; a new "Sleep" at 8:00:10 has Weight's old fingerprint as its own.
    const clash = parseExport(text([["8:00:09", "Jordan Test", "Weight: 180.4"], ["8:00:10", "Jordan Test", "Sleep: 6"]]), NY);
    const one = parseExport(text([["8:00:10", "Jordan Test", "Weight: 180.4"]]), NY);
    const out = alignToStored(clash, storeOf(one));
    expect(out.messages[0].fingerprint).toBe(one.messages[0].fingerprint);
    expect(out.messages[1].fingerprint).not.toBe(one.messages[0].fingerprint);
    expect(out.messages[1].at).toEqual(clash.messages[1].at);
    expect(alignToStored(parseExport(text([["8:00:09", "Jordan Test", "Weight: 180.4"], ["8:00:10", "Jordan Test", "Sleep: 6"]]), NY), storeOf(one)).messages[1].fingerprint).toBe(out.messages[1].fingerprint);
  });

  it("counts several new same-key messages on past every fingerprint others took, in order", () => {
    // Three stored texts at 8:00:10 (counts 0-2) arrive a second early; three new ones at 8:00:10 then find counts 0-2
    // taken, and go on to 3, 4 and 5, as six messages at 8:00:10 would number them.
    const stored3: Line[] = [["8:00:10", "Jordan Test", "A"], ["8:00:10", "Jordan Test", "B"], ["8:00:10", "Jordan Test", "C"]];
    const fresh: Line[] = [["8:00:10", "Jordan Test", "D"], ["8:00:10", "Jordan Test", "E"], ["8:00:10", "Jordan Test", "F"]];
    const had = parseExport(text(stored3), NY);
    const out = alignToStored(parseExport(text([...shifted(stored3, -1), ...fresh]), NY), storeOf(had));
    const six = parseExport(text([...stored3, ...fresh]), NY);
    expect(fps(out)).toEqual(fps(six));
    expect(out.messages.slice(3).map((m) => m.at)).toEqual(six.messages.slice(3).map((m) => m.at));
  });

  it("prefers the reading that finds the most stored rows, then fills in from the others", () => {
    const at = (t: string, body = "ok") => parseExport(text([[t, "Jordan Test", body]]), NY).messages[0];
    const p = parseExport(text([["8:00:10", "Jordan Test", "ok"]]), NY);
    expect(alignToStored(p, storeOf(parseExport(text([["8:00:10", "Jordan Test", "ok"]]), NY)))).toEqual(p);
    for (const t of ["8:00:09", "8:00:11"]) {
      const other = at(t);
      expect(alignToStored(p, new Map([[other.fingerprint, "ok"]])).messages[0]).toMatchObject({ fingerprint: other.fingerprint, at: other.at });
    }
  });
});

describe("parseExport: long messages", () => {
  const ms = (f: () => void) => {
    const start = performance.now();
    f();
    return performance.now() - start;
  };
  const head = `[10/26/26, 8:01:20${NNBSP}AM] Jordan Test: `;
  const spaces = " ".repeat(65_000);

  it("parses a long run of spaces quickly, and keeps it", () => {
    let p = parseExport(`${head}${spaces}`, NY);
    expect(ms(() => (p = parseExport(`${head}${spaces}`, NY)))).toBeLessThan(200);
    expect(p.messages[0].text).toBe(spaces);
    expect(ms(() => (p = parseExport(`${head}${spaces}x`, NY)))).toBeLessThan(200);
    expect(p.messages[0]).toMatchObject({ text: `${spaces}x`, edited: false });
    const blank = "\n \t".repeat(20_000);
    expect(ms(() => (p = parseExport(`${head}${LRM}<attached: 00000001-PHOTO-a.jpg>${blank}x${blank}`, NY)))).toBeLessThan(200);
    expect(p.messages[0].text).toBe(" \tx"); // blank lines go, the last line's own spaces stay
    expect(ms(() => (p = parseExport(`${head}${"<attached: ".repeat(6_000)}`, NY)))).toBeLessThan(200);
    expect(p.messages[0].attachment).toBeNull();
  });

  it("still cuts the edited marker with the spaces before it", () => {
    const p = parseExport(`${head}Done${spaces}${LRM}<This message was edited>`, NY);
    expect(p.messages[0]).toMatchObject({ text: "Done", edited: true });
    expect(parseExport(`${head}a <attached: > <attached: b.jpg>`, NY).messages[0]).toMatchObject({
      text: "a <attached: > ",
      attachment: { name: "b.jpg", kind: "photo" },
    });
  });
});

describe("parseExport: limits on a crafted export", () => {
  // Header-shaped lines a client could type: each one is a message, here each from its own made-up sender.
  const line = (i: number, sender: string, body = "x") => `[10/26/26, 8:01:20${NNBSP}AM] ${sender}: ${body}`;
  const forged = (n: number, senderOf: (i: number) => string, body?: string) =>
    Array.from({ length: n }, (_, i) => line(i, senderOf(i), body)).join("\n");

  it("lists many distinct senders once each, in order of first appearance", () => {
    // Every sender up to the limit, then each again: the list is built in one pass, not one search per message.
    const p = parseExport(forged(MAX_SENDERS * 20, (i) => `Fake Sender ${i % MAX_SENDERS}`), NY);
    expect(p.messages).toHaveLength(MAX_SENDERS * 20);
    expect(p.senders).toHaveLength(MAX_SENDERS);
    expect(p.senders[0]).toBe("Fake Sender 0");
    expect(p.senders[MAX_SENDERS - 1]).toBe(`Fake Sender ${MAX_SENDERS - 1}`);
  }, 20_000);

  it("refuses more senders than the limit", () => {
    const text = forged(MAX_SENDERS + 1, (i) => `Fake Sender ${i}`);
    expect(() => parseExport(text, NY)).toThrow(ExportParseError);
    expect(() => parseExport(text, NY)).toThrow(/^The export has more than 1,000 senders/);
  });

  it("takes an export of exactly the message limit", () => {
    expect(parseExport(forged(MAX_MESSAGES, () => "Jordan Test"), NY).messages).toHaveLength(MAX_MESSAGES);
  }, 30_000);

  it("refuses more messages than the limit", () => {
    // Refused while the lines are read, before any message is built.
    expect(() => parseExport(forged(MAX_MESSAGES + 1, () => "Jordan Test"), NY)).toThrow(/^The export has more than 100,000 messages/);
  }, 20_000);

  it("refuses more attachment lines than the limit, even all naming one file", () => {
    const body = `${LRM}<attached: 00000001-PHOTO-2026-10-26-08-01-15.jpg>`;
    expect(parseExport(forged(MAX_ATTACHMENTS, () => "Jordan Test", body), NY).messages).toHaveLength(MAX_ATTACHMENTS);
    expect(() => parseExport(forged(MAX_ATTACHMENTS + 1, () => "Jordan Test", body), NY)).toThrow(/^The export has more than 10,000 attachments/);
  });
});

describe("attachment names", () => {
  it("reads the kind from the iPhone name or the extension", () => {
    expect(attachmentKind("00000003-PHOTO-2026-10-26-08-01-15.jpg")).toBe("photo");
    expect(attachmentKind("00000004-STICKER-2026-10-26-08-01-15.webp")).toBe("sticker");
    expect(attachmentKind("IMG-20261026-WA0001.JPEG")).toBe("photo");
    expect(attachmentKind("PTT-20261026-WA0002.opus")).toBe("audio");
    expect(attachmentKind("notes.xyz")).toBe("other");
  });

  it("drops the iPhone sequence number from the key, only on iPhone", () => {
    expect(attachmentKey("00000003-PHOTO-2026-10-26-08-01-15.jpg", "ios")).toBe("PHOTO-2026-10-26-08-01-15.jpg");
    expect(attachmentKey("00000007-IMG_1234.JPG", "ios")).toBe("IMG_1234.JPG");
    expect(attachmentKey("20261026-plan.pdf", "android")).toBe("20261026-plan.pdf");
    expect(attachmentKey("2026-plan.pdf", "ios")).toBe("2026-plan.pdf");
  });
});
