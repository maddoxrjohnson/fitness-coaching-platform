import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DeletionCounts } from "@/lib/people/delete";

vi.mock("@/app/app/actions", () => ({ deleteClientAction: vi.fn() }));

const { default: DeletePersonForm } = await import("./DeletePersonForm");

describe("what Delete this person says it deletes", () => {
  it("shows every count, so nothing goes that the coach was not told about", () => {
    const counts: DeletionCounts = { checkins: 11, messages: 12, photos: 13, planVersions: 14, applications: 15, checkouts: 16, intakes: 17, questions: 18, paymentsKept: 19 };
    const html = renderToStaticMarkup(<DeletePersonForm clientId="c" name="Avery Test" counts={counts} sheetFileId={null} refusals={[]} />);
    const text = html.replace(/<[^>]+>/g, " ");
    expect(Object.entries(counts).filter(([, n]) => !text.includes(` ${n} `))).toEqual([]);
    expect(html).toContain("<li>18 questions sent from the site under their email</li>");
  });
});
