import { describe, expect, it } from "vitest";
import { filterClients } from "./search";
import type { DisplayStatus } from "./status";

const status = (display: DisplayStatus) => ({ display, dueDate: null, deadline: null, count: 0, expected: 1, earlierDay: null, sameDays: 0, needsAttention: false, openDays: [] });

const clients = [
  { name: "Ava Stone", status: status("overdue") },
  { name: "Ben Ortiz", status: status("to_review") },
  { name: "Cara Lund", status: status("done") },
  { name: "Dev Rao", status: status("waiting") },
  { name: "Eli Park", status: status("no_schedule") },
];

describe("filterClients", () => {
  it("keeps everyone for an empty or blank query", () => {
    expect(filterClients(clients, "")).toHaveLength(5);
    expect(filterClients(clients, "   ")).toHaveLength(5);
  });
  it("matches names case-insensitively on any part", () => {
    expect(filterClients(clients, "ORT").map((c) => c.name)).toEqual(["Ben Ortiz"]);
  });
  it("matches status labels", () => {
    expect(filterClients(clients, "to review").map((c) => c.name)).toEqual(["Ben Ortiz"]);
    expect(filterClients(clients, "overdue").map((c) => c.name)).toEqual(["Ava Stone"]);
    expect(filterClients(clients, "waiting").map((c) => c.name)).toEqual(["Dev Rao"]);
    expect(filterClients(clients, "no schedule").map((c) => c.name)).toEqual(["Eli Park"]);
  });
  it("requires every word to match", () => {
    expect(filterClients(clients, "ava done")).toEqual([]);
    expect(filterClients(clients, "cara done")).toHaveLength(1);
  });
});
