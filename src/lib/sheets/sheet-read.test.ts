import { describe, expect, it } from "vitest";
import { DASHBOARD_READ_FIELDS } from "./dashboard-read";
import { DAY_NOTES_READ_FIELDS } from "./day-notes-read";
import { formattedInPart, linkBehindText } from "./sheet-read";
import { STANDARD_TEXTS_READ_FIELDS } from "./standard-texts-read";
import { SUPPLEMENTS_READ_FIELDS } from "./supplements-read";
import { TRAINING_READ_FIELDS } from "./training-read";

describe("formattedInPart", () => {
  it("is asked for by every reader whose cells Update sheet rewrites as values", () => {
    // Without the runs' own formats in the mask, the check sees nothing on a real sheet.
    for (const fields of [DASHBOARD_READ_FIELDS, DAY_NOTES_READ_FIELDS, STANDARD_TEXTS_READ_FIELDS, SUPPLEMENTS_READ_FIELDS, TRAINING_READ_FIELDS])
      expect(fields).toContain("textFormatRuns(startIndex,format)");
  });

  it("comes with the cell's own link and its smart chips in every one of those masks", () => {
    // The readers' tests build cells by hand, so only this sees a mask that stops asking for them.
    for (const fields of [DASHBOARD_READ_FIELDS, DAY_NOTES_READ_FIELDS, STANDARD_TEXTS_READ_FIELDS, SUPPLEMENTS_READ_FIELDS, TRAINING_READ_FIELDS]) {
      expect(fields).toMatch(/[(,]hyperlink[,)]/);
      expect(fields).toMatch(/[(,]chipRuns[,)]/);
    }
  });

  it("counts the coach's own format, also on a linked run, but not Sheets' link styling or empty formats", () => {
    const link = { uri: "https://example.com" };
    const blue = { rgbColor: { blue: 1 } };
    expect(formattedInPart({})).toBe(false);
    expect(formattedInPart({ textFormatRuns: [{}, { startIndex: 3, format: {} }] })).toBe(false);
    expect(formattedInPart({ textFormatRuns: [{ format: { link, underline: true, foregroundColorStyle: blue } }] })).toBe(false);
    expect(formattedInPart({ textFormatRuns: [{ format: { link, underline: true, bold: true } }] })).toBe(true);
    expect(formattedInPart({ textFormatRuns: [{ startIndex: 4, format: { bold: true } }] })).toBe(true);
    expect(formattedInPart({ textFormatRuns: [{ format: { underline: true } }] })).toBe(true);
  });
});

describe("linkBehindText", () => {
  it("is asked for the link on the cell's own format by every reader whose cells Update sheet rewrites as values", () => {
    // Without it, a cell with two links comes back with no hyperlink and only the runs are checked.
    for (const fields of [DASHBOARD_READ_FIELDS, DAY_NOTES_READ_FIELDS, STANDARD_TEXTS_READ_FIELDS, SUPPLEMENTS_READ_FIELDS, TRAINING_READ_FIELDS])
      expect(fields).toMatch(/[(,]userEnteredFormat\(textFormat\(link\)\)[,)]/);
  });

  const run = (startIndex: number, uri?: string) => ({ startIndex, format: uri === undefined ? {} : { link: { uri } } });
  const sentence = "Mail test@example.com today";

  it("checks each linked run against its own text, and the cell's own link only when no run carries one", () => {
    expect(linkBehindText({}, "plain")).toBe(false);
    expect(linkBehindText({ hyperlink: "https://example.com" }, " https://example.com ")).toBe(false);
    expect(linkBehindText({ hyperlink: "https://example.com/secret" }, "Secret page")).toBe(true);
    const typed = "See https://example.com today";
    expect(linkBehindText({ hyperlink: "https://example.com", textFormatRuns: [{}, run(4, "https://example.com"), run(23)] }, typed)).toBe(false);
    expect(linkBehindText({ textFormatRuns: [{}, run(4, "https://example.com/secret"), run(23)] }, typed)).toBe(true);
  });

  it("refuses an address shown in the cell when its link sits on other words", () => {
    const typed = "https://example.com or click here";
    expect(linkBehindText({ textFormatRuns: [{}, run(23, "https://example.com")] }, typed)).toBe(true);
    const mail = "test@example.com or mail here";
    expect(linkBehindText({ textFormatRuns: [{}, run(20, "mailto:test@example.com")] }, mail, { mailto: true })).toBe(true);
  });

  it("refuses a cell link that is none of the runs' links and not the cell's text", () => {
    const typed = "https://example.com";
    expect(linkBehindText({ hyperlink: "https://example.com/secret", textFormatRuns: [run(0, "https://example.com")] }, typed)).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com", textFormatRuns: [run(0, "https://example.com")] }, typed)).toBe(false);
  });

  it("reads a linked first run with no start as starting at 0, and a linked last run as running to the end", () => {
    expect(linkBehindText({ textFormatRuns: [{ format: { link: { uri: "https://example.com" } } }, run(19)] }, "https://example.com today")).toBe(false);
    expect(linkBehindText({ textFormatRuns: [{}, run(4, "https://example.com")] }, "See https://example.com")).toBe(false);
  });

  it("checks a link on the cell's format against the whole text, whatever the runs link", () => {
    const format = (uri: string) => ({ userEnteredFormat: { textFormat: { link: { uri } } } });
    const typed = "See https://example.com today";
    expect(linkBehindText(format("https://example.com"), "https://example.com")).toBe(false);
    expect(linkBehindText(format("https://example.com/secret"), "Secret page")).toBe(true);
    // Sheets sends no hyperlink for a cell with two links; the run's own address is fine, the format's link is not.
    expect(linkBehindText({ ...format("https://example.com/secret"), textFormatRuns: [{}, run(4, "https://example.com"), run(23)] }, typed)).toBe(true);
    // The text around a run falls back to the format's link, so a run linking the same address does not excuse it.
    expect(linkBehindText({ ...format("https://example.com"), hyperlink: "https://example.com", textFormatRuns: [{}, run(4, "https://example.com"), run(23)] }, typed)).toBe(true);
    expect(linkBehindText(format("mailto:test@example.com"), "test@example.com", { mailto: true })).toBe(false);
    expect(linkBehindText(format("mailto:test@example.com"), "test@example.com")).toBe(true);
    expect(linkBehindText(format("https://example.com"), " https://example.com ")).toBe(false);
    // A format link the runs cover entirely: Update sheet clears the runs and sets the format link only to the address the whole text is, but it is refused on the safe side.
    expect(linkBehindText({ ...format("https://example.com/secret"), textFormatRuns: [run(0, "https://example.com")] }, "https://example.com")).toBe(true);
  });

  it("takes an address in the spelling Sheets links it with, as read from a live sheet", () => {
    // Shapes as Sheets returned them for an address typed in a sentence and one typed alone.
    const sentence = "See https://example.com today";
    expect(linkBehindText({ textFormatRuns: [{ format: {} }, run(4, "https://example.com/"), run(23)] }, sentence)).toBe(false);
    const alone = { userEnteredFormat: { textFormat: { link: { uri: "https://example.com/" } } }, hyperlink: "https://example.com/" };
    expect(linkBehindText(alone, "https://example.com")).toBe(false);
    // Another path, query or host is still another address.
    expect(linkBehindText({ hyperlink: "https://example.com/secret" }, "https://example.com")).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com/?a=1" }, "https://example.com")).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.org/" }, "https://example.com")).toBe(true);
    // Only the empty path's slash: no other spelling URL parsing would call the same.
    expect(linkBehindText({ hyperlink: "https://example.com/a/" }, "https://example.com/a")).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com/" }, "HTTPS://Example.com")).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com/secret" }, "https://example.com\\secret")).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com/secret" }, "https://example.com/public/../secret")).toBe(true);
    expect(linkBehindText({ hyperlink: "mailto:test@example.com/" }, "test@example.com", { mailto: true })).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com//" }, "https://example.com/")).toBe(true);
    expect(linkBehindText({ hyperlink: "https://example.com?/" }, "https://example.com?")).toBe(true);
    // A label Sheets linked with Ctrl+K on the whole cell.
    expect(linkBehindText({ userEnteredFormat: { textFormat: { link: { uri: "https://example.org/" } } }, hyperlink: "https://example.org/" }, "Form Video")).toBe(true);
  });

  it("refuses a linked run whose text holds a space or line break, whatever the link", () => {
    const lines = "See https://example.com/\nsecret today";
    expect(linkBehindText({ textFormatRuns: [{}, run(4, "https://example.com/secret"), run(31)] }, lines)).toBe(true);
    const spaced = "Go https://example.com/my form now";
    expect(linkBehindText({ textFormatRuns: [{}, run(3, "https://example.com/my%20form"), run(30)] }, spaced)).toBe(true);
    const mail = "a\nb@example.com";
    expect(linkBehindText({ textFormatRuns: [run(0, "mailto:ab@example.com")] }, mail, { mailto: true })).toBe(true);
  });

  it("compares a mailto: link with the address as typed, capitals included", () => {
    expect(linkBehindText({ hyperlink: "mailto:Test@Example.com" }, "Test@Example.com", { mailto: true })).toBe(false);
    expect(linkBehindText({ hyperlink: "mailto:Test@Example.com" }, "test@example.com", { mailto: true })).toBe(true);
  });

  it("never refuses an empty cell, whatever link it carries", () => {
    const format = { userEnteredFormat: { textFormat: { link: { uri: "https://example.com" } } } };
    expect(linkBehindText(format, "")).toBe(false);
    expect(linkBehindText({ ...format, hyperlink: "https://example.com" }, " ")).toBe(false);
  });

  it("takes an email address linked as mailto: only when asked to", () => {
    const cell = { textFormatRuns: [{}, run(5, "mailto:test@example.com"), run(21)] };
    expect(linkBehindText(cell, sentence)).toBe(true);
    expect(linkBehindText(cell, sentence, { mailto: true })).toBe(false);
    expect(linkBehindText({ hyperlink: "mailto:test@example.com" }, "test@example.com", { mailto: true })).toBe(false);
    expect(linkBehindText({ hyperlink: "mailto:other@example.com" }, "test@example.com", { mailto: true })).toBe(true);
  });
});
