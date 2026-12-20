import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ContactLine from "./ContactLine";

const text = (html: string) => html.replace(/<[^>]+>/g, "");

describe("ContactLine", () => {
  it("shows the phone and email, or the one there is, or nothing", () => {
    const both = renderToStaticMarkup(<ContactLine phone="(555) 555-0100" email="avery@example.com" />);
    expect(text(both)).toBe("(555) 555-0100 · avery@example.com");
    expect(both).toContain('href="mailto:avery@example.com"');
    expect(text(renderToStaticMarkup(<ContactLine phone="(555) 555-0100" email={null} />))).toBe("(555) 555-0100");
    expect(text(renderToStaticMarkup(<ContactLine phone={null} email="avery@example.com" />))).toBe("avery@example.com");
    expect(renderToStaticMarkup(<ContactLine phone={null} email={null} />)).toBe("");
  });

  it("escapes an address that would add fields to the mail link", () => {
    expect(renderToStaticMarkup(<ContactLine phone={null} email="a?bcc=b@example.com" />)).toContain('href="mailto:a%3Fbcc%3Db@example.com"');
  });
});
