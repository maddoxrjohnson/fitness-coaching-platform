import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { needsYou } from "@/lib/dashboard/needs-you";
import type { ClientListItem } from "@/lib/dashboard/queries";
import ClientList from "./ClientList";

const empty = (over: { q?: string; onboarding?: number }) => renderToStaticMarkup(<ClientList clients={[]} selectedId={null} {...over} />);

describe("ClientList with nobody on it", () => {
  it("says there are no clients only when nobody is onboarding either", () => {
    expect(empty({})).toContain("No clients yet.");
    expect(empty({ onboarding: 2 })).toContain("No active clients yet.");
    expect(empty({ onboarding: 2 })).not.toContain("No clients yet.");
    expect(empty({ onboarding: 2, q: "zed" })).toContain("No clients match");
  });

  it("shows no group heading over an empty list", () => {
    expect(empty({})).not.toContain("<h2");
    expect(empty({ q: "zed" })).not.toContain("<h2");
  });
});

describe("ClientList groups", () => {
  const person = (name: string, needsAttention: boolean, reviewCount = 0): ClientListItem => ({
    id: name,
    name,
    initials: "AT",
    timezone: "UTC",
    week: 1,
    status: { display: needsAttention ? "overdue" : "done", dueDate: null, deadline: null, count: 0, expected: 1, earlierDay: null, sameDays: 0, needsAttention, openDays: [] },
    line: "",
    reviewCount,
  });
  const list = (...clients: ClientListItem[]) => renderToStaticMarkup(<ClientList clients={clients} selectedId={null} />);

  it("heads only the groups that have someone in them", () => {
    const needy = person("Avery Test", true);
    const fine = person("Blake Test", false);
    const onlyNeedy = list(needy);
    expect(onlyNeedy).toContain("Needs you");
    expect(onlyNeedy).not.toContain("Everyone else");
    const onlyFine = list(fine);
    expect(onlyFine).toContain(">Clients</h2>");
    expect(onlyFine).toContain("Blake Test");
    const both = list(needy, fine);
    expect(both).toContain("Everyone else");
    expect(both).toContain("Avery Test");
    expect(both).toContain("Blake Test");
  });

  it("puts a client with only items to review in Needs you, as the count above the list does", () => {
    const review = person("Casey Test", false, 2);
    expect(list(review)).toContain("Needs you");
    expect([person("Avery Test", true), person("Blake Test", false), review].filter(needsYou).map((c) => c.name)).toEqual(["Avery Test", "Casey Test"]);
  });
});
