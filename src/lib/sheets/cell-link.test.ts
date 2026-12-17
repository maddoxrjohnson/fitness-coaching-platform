import { describe, expect, it } from "vitest";
import { writtenLink } from "./cell-link";
import { formattedInPart, linkBehindText } from "./sheet-read";

describe("writtenLink", () => {
  it("links text that is one http(s) address, as written", () => {
    expect(writtenLink("https://example.com/test")).toBe("https://example.com/test");
    expect(writtenLink("http://example.com/a?b=1#c")).toBe("http://example.com/a?b=1#c");
    expect(writtenLink("https://example.com/a%20b")).toBe("https://example.com/a%20b");
  });

  it("links an address with no path in the spelling Sheets gives it, the slash of an empty path", () => {
    expect(writtenLink("https://example.com")).toBe("https://example.com/");
    expect(writtenLink("https://example.com/")).toBe("https://example.com/");
  });

  it("takes the whole text once trimmed", () => {
    expect(writtenLink("  https://example.com/test \n")).toBe("https://example.com/test");
  });

  it("links nothing else", () => {
    for (const text of [
      "",
      "   ",
      "Creatine",
      "example.com",
      "www.example.com",
      "See https://example.com/test",
      "https://example.com/test today",
      "https://example.com/a b",
      "https://example.com/a\nb",
      "https://",
      "ftp://example.com/",
      "javascript:alert(1)",
      "mailto:test@example.com",
      "test@example.com",
    ])
      expect(writtenLink(text), JSON.stringify(text)).toBeUndefined();
  });

  it("links no address that URL parsing would spell another way", () => {
    for (const text of [
      "HTTPS://example.com/a",
      "https://Example.com/a",
      "https://example.com:443/a",
      "https://example.com\\a",
      "https://example.com/a/../b",
      "https://example.com/a/./b",
      "https://exämple.com/",
      "https://example.com/ä",
      "https://example.com/a<b",
    ])
      expect(writtenLink(text), text).toBeUndefined();
  });

  it("links no address with characters Sheets might store another way, an odd host or a user name", () => {
    for (const text of [
      "https://example.com/a|b",
      "https://example.com/css?family=Roboto|Open+Sans",
      "https://example.com/?filter[brand]=x",
      "https://example.com/?q={x}",
      "https://example.com/a^b",
      "https://example.com/#{x}",
      "https://example.com/%",
      "https://example.com/%zz",
      "https://example.com/%7e",
      "http://a",
      "http://localhost/",
      "https://-x.com/",
      "https://e_x.com/",
      "https://example.com./",
      "http://[::1]/",
      "https://user:pass@example.com/", // trufflehog:ignore
      "https://example.com@example.org/",
    ])
      expect(writtenLink(text), text).toBeUndefined();
    // Escapes in capitals and the reserved characters are fine (not "'" in a query, which URL parsing escapes).
    expect(writtenLink("https://example.com/%7E?a=1&b=2,3;c=(4)!*+$")).toBe("https://example.com/%7E?a=1&b=2,3;c=(4)!*+$");
    expect(writtenLink("https://www.example.co.uk/a-b_c~d/e.f")).toBe("https://www.example.co.uk/a-b_c~d/e.f");
    expect(writtenLink("http://127.0.0.1/")).toBe("http://127.0.0.1/");
  });

  it("with mailto, links text that looks like one email address as mailto: plus itself", () => {
    expect(writtenLink("test@example.com", { mailto: true })).toBe("mailto:test@example.com");
    expect(writtenLink(" test+coach@example.com ", { mailto: true })).toBe("mailto:test+coach@example.com");
    for (const text of ["", "test", "a b@example.com", "a@b@example.com", "test@", "@example.com", "mailto:test@example.com", "test@example.com?subject=hi", "test@example.com/x", "a,b@example.com", "a;b@example.com", "a%40b@example.com", "test@localhost", "test@e_x.com"])
      expect(writtenLink(text, { mailto: true }), text).toBeUndefined();
    // An http(s) address there still gets its own link.
    expect(writtenLink("https://example.com/test", { mailto: true })).toBe("https://example.com/test");
  });

  it("gives only links a reader accepts on the text written", () => {
    // What the app writes must read back clean: the link on the cell's format, and the cell's link as Sheets reports it.
    const texts = ["https://example.com", "https://example.com/test", " https://example.com/x?y=1 ", "http://example.com/#top", "https://example.com/a%20b", "test@example.com"];
    for (const mailto of [false, true])
      for (const text of texts) {
        const uri = writtenLink(text, { mailto });
        if (uri === undefined) continue;
        expect(linkBehindText({ userEnteredFormat: { textFormat: { link: { uri } } }, hyperlink: uri }, text, { mailto }), `${text} ${mailto}`).toBe(false);
        // Or as one linked run over the whole text, in the link's own blue and underline.
        const run = { textFormatRuns: [{ startIndex: 0, format: { link: { uri }, underline: true, foregroundColorStyle: { rgbColor: { blue: 0.8 } } } }], hyperlink: uri };
        expect(linkBehindText(run, text, { mailto }), `${text} ${mailto} run`).toBe(false);
        expect(formattedInPart(run), `${text} ${mailto} run`).toBe(false);
      }
  });
});
