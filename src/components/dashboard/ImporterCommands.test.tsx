import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import ImporterCommands from "./ImporterCommands";

describe("ImporterCommands", () => {
  it("renders closed, with the commands mounted but hidden", () => {
    const html = renderToStaticMarkup(<ImporterCommands commands={[{ what: "Run it", command: "npm run checkins:inbox" }]} />);
    expect(html).toMatch(/<h3[^>]*><button[^>]*aria-expanded="false"[^>]*aria-controls="importer-commands"/);
    expect(html).toContain("Importer commands");
    expect(html).toMatch(/<svg [^>]*aria-hidden="true"/);
    expect(html).toMatch(/<div id="importer-commands" hidden="">/);
    expect(html).toContain("npm run checkins:inbox");
  });
});
